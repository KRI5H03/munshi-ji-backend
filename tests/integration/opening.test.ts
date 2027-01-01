// Opening balance per party. Opt-in, see payments.test.ts for how to run.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import { auditLogs, items } from "../../src/db/schema/index.js";
import { duesFor, getAccount } from "../../src/services/account.service.js";
import { deleteContactIfUnused } from "../../src/services/contact-usage.service.js";
import { updateContact } from "../../src/services/contact.service.js";
import { setOpening, type Side } from "../../src/services/opening.service.js";
import { cancelPayment, payOpening, receivePayment } from "../../src/services/payment.service.js";
import { createPurchase } from "../../src/services/purchase.service.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { payOpeningSchema, receivePaymentSchema } from "../../src/validators/payment.validator.js";
import { codeOf, makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("opening balance (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  let n = 0;
  const open = (amount: number, asOn = "2026-10-01", side: Side = "customer", id = side === "customer" ? f.customerId : f.supplierId) =>
    setOpening(f.businessId, f.userId, id, { side, amount, asOn });
  // 1 pc of ₹1,000 + 5% = ₹1,050
  const sell = (date: string, contact = f.customerId) =>
    createSale(f.businessId, f.userId, createSaleSchema.parse({ date, billedToContactId: contact, lines: [{ itemId: f.itemId, qty: 1, rate: 100_000 }] }));
  const buy = (date: string) =>
    createPurchase(f.businessId, f.userId, createPurchaseSchema.parse({ date, supplierContactId: f.supplierId, supplierInvoiceNo: `O-${++n}`, lines: [{ kind: "item", itemId: f.itemId, qtyMilli: 1000, rate: 100_000 }] }));
  const receive = (amount: number, date = "2026-11-20", kasar = 0) =>
    receivePayment(f.businessId, f.userId, receivePaymentSchema.parse({ contactId: f.customerId, date, amount, kasar, mode: "cash" }));
  const side = async () => (await getAccount(f.businessId, f.customerId, "oldest")).asCustomer!;

  beforeEach(async () => {
    f = await makeFirm(100);
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("part-paid, fully paid, then overpaid: opening first, then the bill, then advance", async () => {
    await open(500_000);
    await sell("2026-10-10"); // ₹1,050
    expect(await side()).toMatchObject({ owed: 605_000, oldestUnpaidDate: "2026-10-01", opening: { due: 500_000, state: "unpaid" } });
    await receive(200_000);
    expect(await side()).toMatchObject({ owed: 405_000, oldestUnpaidDate: "2026-10-01", opening: { paid: 200_000, due: 300_000, state: "part_paid" }, bills: [{ state: "unpaid" }] });
    await receive(300_000);
    expect(await side()).toMatchObject({ owed: 105_000, oldestUnpaidDate: "2026-10-10", opening: { due: 0, state: "paid" }, bills: [{ state: "unpaid" }] });
    const r = await receive(155_000);
    expect(await side()).toMatchObject({ owed: 0, surplus: 50_000, oldestUnpaidDate: null, bills: [{ state: "paid" }] });
    await cancelPayment(f.businessId, f.userId, r.id, { reason: "test" });
    expect(await side()).toMatchObject({ owed: 105_000, surplus: 0 });
    // The Customers list says the same.
    expect((await duesFor(f.businessId, [f.customerId])).get(f.customerId)).toMatchObject({ owed: 105_000, oldestUnpaidDate: "2026-10-10" });
  });

  it("bills and payments ON the opening date are fine; one day older is refused", async () => {
    await open(100_000);
    await open(100_000, "2026-10-01", "supplier");
    expect(await codeOf(sell("2026-10-01"))).toBe("OK");
    expect(await codeOf(receive(100, "2026-10-01"))).toBe("OK");
    expect(await codeOf(buy("2026-10-01"))).toBe("OK");
    expect(await codeOf(sell("2026-09-30"))).toBe("BEFORE_OPENING");
    expect(await codeOf(receive(100, "2026-09-30"))).toBe("BEFORE_OPENING");
    expect(await codeOf(buy("2026-09-30"))).toBe("BEFORE_OPENING");
    // A refused bill leaves nothing behind: next number has no gap, stock is back.
    expect((await sell("2026-10-02")).invoiceNo).toBe("2/2026-27");
    expect((await db.select().from(items).where(eq(items.id, f.itemId)))[0]!.stockQty).toBe(99);
  });

  it("refuses a date after an existing bill or payment, and says why; cancelled ones do not count", async () => {
    const bill = await sell("2026-10-05");
    await expect(open(100_000, "2026-10-06")).rejects.toMatchObject({ code: "OLDER_ENTRIES", message: expect.stringMatching(/already has bill 1\/2026-27 dated 05-10-2026, before 06-10-2026/) });
    expect(await codeOf(open(100_000, "2026-10-05"))).toBe("OK");
    await cancelSale(f.businessId, f.userId, bill.id, { reason: "test" });
    expect(await codeOf(open(100_000, "2026-10-06"))).toBe("OK");
    await receive(100, "2026-10-07");
    await expect(open(100_000, "2026-10-08")).rejects.toMatchObject({ message: expect.stringMatching(/receipt R-1\/2026-27 dated 07-10-2026/) });
  });

  it("a bill and an opening date saved at the same moment never both win", async () => {
    for (let i = 0; i < 10; i++) {
      f = await makeFirm(100);
      const got = await Promise.all([codeOf(sell("2026-10-05")), codeOf(open(100_000, "2026-10-06"))]);
      expect(got.sort()).toEqual(expect.arrayContaining(["OK"]));
      expect(got.filter((c) => c === "OK")).toHaveLength(1);
    }
  });

  it("the two sides are separate, need the right party, and refuse the future", async () => {
    await open(100_000, "2026-10-01", "customer", f.bothId);
    await open(70_000, "2026-10-02", "supplier", f.bothId);
    const a = await getAccount(f.businessId, f.bothId);
    expect([a.asCustomer!.owed, a.asSupplier!.owed, a.asSupplier!.oldestUnpaidDate]).toEqual([100_000, 70_000, "2026-10-02"]);
    expect(await codeOf(open(1, "2026-10-01", "supplier", f.customerId))).toBe("NOT_A_SUPPLIER");
    expect(await codeOf(open(1, "2099-01-01"))).toBe("FUTURE_DATE");
    expect(await codeOf(updateContact(f.businessId, f.bothId, { contactType: "customer" }))).toBe("PARTY_TYPE_IN_USE");
  });

  describe("paying a supplier's opening balance", () => {
    const pay = (amount: number, date = "2026-11-20") =>
      payOpening(f.businessId, f.userId, payOpeningSchema.parse({ contactId: f.supplierId, date, amount, mode: "cash" }));
    const owe = async () => (await getAccount(f.businessId, f.supplierId, "oldest")).asSupplier!;

    it("in parts, never more than is left; the purchase stays unpaid", async () => {
      expect(await codeOf(pay(100))).toBe("NO_OPENING");
      await open(1_000_000, "2026-10-01", "supplier");
      await buy("2026-10-10"); // ₹1,050
      await pay(400_000);
      expect(await owe()).toMatchObject({ owed: 705_000, oldestUnpaidDate: "2026-10-01", opening: { paid: 400_000, due: 600_000, state: "part_paid" }, bills: [{ state: "unpaid" }] });
      await expect(pay(600_001)).rejects.toMatchObject({ code: "MORE_THAN_LEFT", message: "Only ₹6,000.00 is left of the opening balance." });
      const last = await pay(600_000);
      expect(await owe()).toMatchObject({ owed: 105_000, oldestUnpaidDate: "2026-10-10", opening: { due: 0, state: "paid" } });
      expect(await codeOf(pay(1))).toBe("MORE_THAN_LEFT");
      await cancelPayment(f.businessId, f.userId, last.id, { reason: "test" });
      expect(await owe()).toMatchObject({ owed: 705_000, opening: { due: 600_000 } });
    });
    it("cannot be set below what is paid, removed, or moved past a payment", async () => {
      await open(1_000_000, "2026-10-01", "supplier");
      await pay(400_000, "2026-10-05");
      expect(await codeOf(open(399_999, "2026-10-01", "supplier"))).toBe("OPENING_ALREADY_PAID");
      expect(await codeOf(open(0, "2026-10-01", "supplier"))).toBe("OPENING_ALREADY_PAID");
      expect(await codeOf(open(1_000_000, "2026-10-06", "supplier"))).toBe("OLDER_ENTRIES");
      expect(await codeOf(pay(100, "2026-09-30"))).toBe("BEFORE_OPENING");
      expect(await codeOf(open(400_000, "2026-10-01", "supplier"))).toBe("OK");
    });
    it("10 payments at once take exactly what is left", async () => {
      await open(500_000, "2026-10-01", "supplier");
      const got = await Promise.all(Array.from({ length: 10 }, () => codeOf(pay(100_000))));
      expect(got.filter((c) => c === "OK")).toHaveLength(5);
      expect((await owe()).owed).toBe(0);
    });
  });

  it("the party cannot be deleted until it is removed; every change is in the audit log", async () => {
    const row = await open(100_000);
    await open(120_000);
    expect(await codeOf(deleteContactIfUnused(f.businessId, f.customerId))).toBe("CONTACT_IN_USE");
    await open(0);
    expect((await side()).opening).toBeNull();
    expect(await codeOf(deleteContactIfUnused(f.businessId, f.customerId))).toBe("OK");
    const log = await db.select().from(auditLogs).where(eq(auditLogs.recordId, row!.id));
    expect(log.map((l) => l.action).sort()).toEqual(["create", "delete", "update"]);
  });
});
