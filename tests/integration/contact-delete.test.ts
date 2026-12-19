// Delete guard and real dates, against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/contact-delete.test.ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "../../src/db/connection.js";
import { businesses, contacts, items, users } from "../../src/db/schema/index.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { createPurchase } from "../../src/services/purchase.service.js";
import { cancelPayment, receivePayment } from "../../src/services/payment.service.js";
import { contactUsage, deleteContactIfUnused } from "../../src/services/contact-usage.service.js";
import { getContact } from "../../src/services/contact.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { receivePaymentSchema } from "../../src/validators/payment.validator.js";

const run = process.env.INTEGRATION === "1";
const err = async (p: Promise<unknown>) => p.then(() => ({ code: "OK", message: "" }), (e: { code?: string; message: string }) => ({ code: e.code, message: e.message }));

describe.skipIf(!run)("delete guard (Postgres)", () => {
  let businessId = "";
  let userId = "";
  let itemId = "";
  const party = async (name: string, contactType: "customer" | "supplier" | "both") =>
    (await db.insert(contacts).values({ businessId, name, contactType, city: "Agra", stateCode: "09" }).returning())[0]!.id;
  const sell = (contact: string, qty = 1) =>
    createSale(businessId, userId, createSaleSchema.parse({ date: "2026-11-10", billedToContactId: contact, lines: [{ itemId, qty, rate: 100_000 }] }));

  beforeAll(async () => {
    const tag = randomUUID().replace(/-/g, "").slice(0, 13).toUpperCase();
    const [u] = await db.insert(users).values({ name: "Test", email: `${tag}@del.local`, passwordHash: "x" }).returning();
    const [b] = await db.insert(businesses).values({ name: "DEL FIRM", gstin: `09${tag}`, stateCode: "09", address: "Agra" }).returning();
    userId = u!.id;
    businessId = b!.id;
    itemId = (await db.insert(items).values({ businessId, description: "KURTA", hsnCode: "62114290", designNo: "DEL-1", unit: "PCS", stockQty: 1000 }).returning())[0]!.id;
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("a party with no bills or payments is deleted", async () => {
    const id = await party("EMPTY PARTY", "customer");
    expect((await contactUsage(businessId, id)).inUse).toBe(false);
    await deleteContactIfUnused(businessId, id);
    expect((await err(getContact(businessId, id))).code).toBe("CONTACT_NOT_FOUND");
  });

  it("a customer with active bills: 409 CONTACT_IN_USE with bills and dues", async () => {
    const id = await party("VISHAL", "customer");
    for (let k = 0; k < 12; k++) await sell(id, k === 0 ? 2 : 1); // 13 pcs × ₹1,050 = ₹13,650
    const e = await err(deleteContactIfUnused(businessId, id));
    expect(e).toEqual({ code: "CONTACT_IN_USE", message: "VISHAL has 12 bills and owes ₹13,650 — can't delete." });
    expect((await getContact(businessId, id)).deletedAt).toBeNull(); // still there
  });

  it("all bills cancelled: deletable again", async () => {
    const id = await party("ONE OFF", "customer");
    const inv = await sell(id);
    expect((await err(deleteContactIfUnused(businessId, id))).code).toBe("CONTACT_IN_USE");
    await cancelSale(businessId, userId, inv.id, { reason: "test" });
    await deleteContactIfUnused(businessId, id);
    expect((await err(getContact(businessId, id))).code).toBe("CONTACT_NOT_FOUND");
  });

  it("a receipt alone (advance) blocks delete until it is cancelled", async () => {
    const id = await party("ADVANCE ONLY", "customer");
    const p = await receivePayment(businessId, userId, receivePaymentSchema.parse({ contactId: id, date: "2026-11-10", amount: 50_000, mode: "cash" }));
    expect(await err(deleteContactIfUnused(businessId, id))).toEqual({ code: "CONTACT_IN_USE", message: "ADVANCE ONLY has 1 payment — can't delete." });
    await cancelPayment(businessId, userId, p.id, { reason: "test" });
    await deleteContactIfUnused(businessId, id);
  });

  it("a supplier with an unpaid purchase: says what you owe them", async () => {
    const id = await party("THREAD HOUSE", "supplier");
    await createPurchase(
      businessId,
      userId,
      createPurchaseSchema.parse({ date: "2026-11-05", supplierContactId: id, supplierInvoiceNo: "TH-1", lines: [{ kind: "item", itemId, qtyMilli: 1_000, rate: 50_000 }] }),
    );
    // No GSTIN on the supplier: no GST, ₹500.
    expect(await err(deleteContactIfUnused(businessId, id))).toEqual({ code: "CONTACT_IN_USE", message: "THREAD HOUSE has 1 bill and you owe them ₹500 — can't delete." });
    expect(await contactUsage(businessId, id)).toMatchObject({ purchaseBills: 1, youOwe: 50_000, inUse: true });
  });
});
