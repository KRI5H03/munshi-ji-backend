// Changing a party's type must not hide a side that is in use, even when a bill is being saved at
// the same moment. Against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/party-type.test.ts
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import { contacts } from "../../src/db/schema/index.js";
import { getContact, updateContact } from "../../src/services/contact.service.js";
import { setOpening } from "../../src/services/opening.service.js";
import { cancelPayment, receivePayment } from "../../src/services/payment.service.js";
import { cancelPurchase, createPurchase } from "../../src/services/purchase.service.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { receivePaymentSchema } from "../../src/validators/payment.validator.js";
import { codeOf, makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("party type change (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  let billNo = 0;
  const sell = (contactId: string) =>
    createSale(f.businessId, f.userId, createSaleSchema.parse({ date: "2026-12-01", billedToContactId: contactId, lines: [{ itemId: f.itemId, qty: 1, rate: 100_000 }] }));
  const buy = (contactId: string) =>
    createPurchase(
      f.businessId,
      f.userId,
      createPurchaseSchema.parse({ date: "2026-12-01", supplierContactId: contactId, supplierInvoiceNo: `T-${++billNo}`, lines: [{ kind: "item", itemId: f.itemId, qtyMilli: 1_000, rate: 50_000 }] }),
    );
  const receive = (contactId: string) =>
    receivePayment(f.businessId, f.userId, receivePaymentSchema.parse({ contactId, date: "2026-12-02", amount: 50_000, mode: "cash" }));
  const change = (contactId: string, contactType: "customer" | "supplier" | "both") => updateContact(f.businessId, contactId, { contactType });
  const messageOf = (p: Promise<unknown>) => p.then(() => "OK", (e: Error) => e.message);

  beforeEach(async () => {
    f = await makeFirm(1_000);
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("an unused party changes freely", async () => {
    for (const to of ["supplier", "both", "customer"] as const) expect((await change(f.customerId, to)).contactType).toBe(to);
  });

  it("customer side in use: no to Supplier, with the reason; Both is fine; free again once cancelled", async () => {
    const bill = await sell(f.customerId);
    const receipt = await receive(f.customerId);
    expect(await messageOf(change(f.customerId, "supplier"))).toBe(
      "Can't change VISHAL GARMENTS to Supplier: it still has 1 sale bill and 1 payment as a customer, which would be hidden. Choose Both instead.",
    );
    expect((await getContact(f.businessId, f.customerId)).contactType).toBe("customer");
    expect((await change(f.customerId, "both")).contactType).toBe("both");
    await cancelSale(f.businessId, f.userId, bill.id, { reason: "test" });
    expect(await codeOf(change(f.customerId, "supplier"))).toBe("PARTY_TYPE_IN_USE"); // the payment alone still blocks
    await cancelPayment(f.businessId, f.userId, receipt.id, { reason: "test" });
    expect((await change(f.customerId, "supplier")).contactType).toBe("supplier");
  });

  it("Both with a purchase: no to Customer, but Supplier is fine", async () => {
    const p = await buy(f.bothId);
    expect(await messageOf(change(f.bothId, "customer"))).toBe(
      "Can't change RAMU KIRANA to Customer: it still has 1 purchase bill as a supplier, which would be hidden. Choose Both instead.",
    );
    expect((await change(f.bothId, "supplier")).contactType).toBe("supplier");
    await cancelPurchase(f.businessId, f.userId, p.id, { reason: "test" });
    expect((await change(f.bothId, "customer")).contactType).toBe("customer");
  });

  it("an opening balance alone blocks it", async () => {
    await setOpening(f.businessId, f.userId, f.customerId, { side: "customer", amount: 10_000, asOn: "2026-10-01" });
    expect(await messageOf(change(f.customerId, "supplier"))).toContain("an opening balance as a customer");
  });

  it("the other details of a party in use can still be edited, also when the form sends the same type", async () => {
    await sell(f.customerId);
    expect((await updateContact(f.businessId, f.customerId, { contactType: "customer", city: "Mathura" })).city).toBe("Mathura");
  });

  it("a bill that read the party before the change waits for it, then is refused", async () => {
    let bill: Promise<string> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(contacts).where(eq(contacts.id, f.customerId)).for("update");
      await tx.update(contacts).set({ contactType: "supplier" }).where(eq(contacts.id, f.customerId));
      bill = codeOf(sell(f.customerId)); // still sees "customer" outside this transaction
      const first = await Promise.race([bill, new Promise((ok) => setTimeout(() => ok("waiting"), 300))]);
      expect(first).toBe("waiting");
    });
    expect(await bill).toBe("NOT_A_CUSTOMER");
  });

  it("bill and type change at the same moment: exactly one wins, every time", async () => {
    for (let k = 0; k < 15; k++) {
      f = await makeFirm(100);
      const sale = await Promise.all([codeOf(sell(f.customerId)), codeOf(change(f.customerId, "supplier"))]);
      expect(sale.filter((c) => c === "OK")).toHaveLength(1);
      const purchase = await Promise.all([codeOf(change(f.supplierId, "customer")), codeOf(buy(f.supplierId))]);
      expect(purchase.filter((c) => c === "OK")).toHaveLength(1);
    }
  });

  it("many bills for one party still save side by side", async () => {
    const got = await Promise.all(Array.from({ length: 12 }, (_, k) => codeOf(k % 2 ? sell(f.bothId) : buy(f.bothId))));
    expect(got.every((c) => c === "OK")).toBe(true);
  });
});
