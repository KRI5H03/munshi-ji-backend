// Runs against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import { businesses, contacts, items, ledgerEntries, payments, users } from "../../src/db/schema/index.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { cancelPurchase, createPurchase, getPurchase } from "../../src/services/purchase.service.js";
import { cancelPayment, markPurchasePaid, receivePayment } from "../../src/services/payment.service.js";
import { duesFor, getAccount } from "../../src/services/account.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { receivePaymentSchema } from "../../src/validators/payment.validator.js";

const run = process.env.INTEGRATION === "1";

describe.skipIf(!run)("payments (Postgres)", () => {
  let businessId = "";
  let otherBusinessId = "";
  let userId = "";
  let customerId = "";
  let supplierId = "";
  let bothId = "";
  let itemId = "";

  const sale = async (date: string, qty: number, contact = customerId) =>
    createSale(businessId, userId, createSaleSchema.parse({ date, billedToContactId: contact, lines: [{ itemId, qty, rate: 100_000 }] }));
  const purchase = async (no: string, paid?: "cash" | "upi", contact = supplierId) =>
    createPurchase(
      businessId,
      userId,
      createPurchaseSchema.parse({
        date: "2026-11-05",
        supplierContactId: contact,
        supplierInvoiceNo: no,
        lines: [{ kind: "item", itemId, qtyMilli: 10_000, rate: 50_000 }],
        ...(paid ? { paid: { mode: paid } } : {}),
      }),
    );
  const receive = (amount: number, kasar = 0, date = "2026-11-20", contactId = customerId) =>
    receivePayment(businessId, userId, receivePaymentSchema.parse({ contactId, date, amount, kasar, mode: "cash" }));
  const account = async (id = customerId, order: "newest" | "oldest" = "oldest") => getAccount(businessId, id, order);
  const code = async (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);

  beforeAll(async () => {
    const tag = randomUUID().replace(/-/g, "").slice(0, 13).toUpperCase();
    const [u] = await db.insert(users).values({ name: "Test", email: `${tag}@pay.local`, passwordHash: "x" }).returning();
    const [b, b2] = await db
      .insert(businesses)
      .values([
        { name: "PAY FIRM", gstin: `09${tag}`, stateCode: "09", address: "Agra" },
        { name: "OTHER FIRM", gstin: `07${tag}`, stateCode: "07", address: "Delhi" },
      ])
      .returning();
    userId = u!.id;
    businessId = b!.id;
    otherBusinessId = b2!.id;
    const rows = await db
      .insert(contacts)
      .values([
        { businessId, name: "VISHAL GARMENTS", contactType: "customer", city: "Agra", stateCode: "09" },
        { businessId, name: "AGRA THREADS", contactType: "supplier", city: "Agra", stateCode: "09", gstin: `09${tag}` },
        { businessId, name: "RAMU KIRANA", contactType: "both", city: "Agra", stateCode: "09" },
      ])
      .returning();
    [customerId, supplierId, bothId] = rows.map((r) => r.id) as [string, string, string];
    const [i] = await db
      .insert(items)
      .values({ businessId, description: "KURTA", hsnCode: "62114290", designNo: "PAY-1", unit: "PCS", stockQty: 1000 })
      .returning();
    itemId = i!.id;
  });

  afterAll(async () => {
    await db.$client.end();
  });

  // ₹1,000 × qty + 5% GST: 2 pcs = ₹2,100, 3 pcs = ₹3,150, 1 pc = ₹1,050.
  let a = { id: "", grandTotal: 0 };
  let b = { id: "", grandTotal: 0 };
  let c = { id: "", grandTotal: 0 };

  it("FIFO part-pay: receipt clears the oldest bill, part of the next", async () => {
    c = await sale("2026-11-12", 1);
    a = await sale("2026-11-01", 2);
    b = await sale("2026-11-08", 3);
    expect([a.grandTotal, b.grandTotal, c.grandTotal]).toEqual([210_000, 315_000, 105_000]);
    const r = await receive(300_000); // ₹3,000 = a (₹2,100) + ₹900 of b
    expect(r).toMatchObject({ receiptNo: "R-1/2026-27", serial: 1, fy: "2026-27", direction: "received", amount: 300_000, kasar: 0 });
    const acc = (await account()).asCustomer!;
    expect(acc.bills.map((x) => [x.id, x.state, x.paid, x.due])).toEqual([
      [a.id, "paid", 210_000, 0],
      [b.id, "part_paid", 90_000, 225_000],
      [c.id, "unpaid", 0, 105_000],
    ]);
    expect(acc).toMatchObject({ owed: 330_000, surplus: 0, oldestUnpaidDate: "2026-11-08" });
    expect(acc.lastPayment).toEqual({ date: "2026-11-20", amount: 300_000, receiptNo: "R-1/2026-27" });
  });

  it("kasar clears like money and gets its own ledger line", async () => {
    // b has ₹2,250 left: ₹2,200 + ₹50 kasar.
    const r = await receive(220_000, 5_000);
    expect(r.receiptNo).toBe("R-2/2026-27");
    const acc = (await account()).asCustomer!;
    expect(acc.bills.find((x) => x.id === b.id)?.state).toBe("paid");
    expect(acc.owed).toBe(105_000);
    const rows = await db.select().from(ledgerEntries).where(eq(ledgerEntries.paymentId, r.id)).orderBy(asc(ledgerEntries.credit));
    expect(rows.map((x) => [x.entryType, x.credit, x.debit])).toEqual([
      ["kasar", 5_000, 0],
      ["payment_received", 220_000, 0],
    ]);
  });

  it("surplus: extra money is an advance, used by the next bill", async () => {
    await receive(155_000); // c is ₹1,050 -> ₹500 extra
    let acc = (await account()).asCustomer!;
    expect([acc.owed, acc.surplus, acc.oldestUnpaidDate]).toEqual([0, 50_000, null]);
    const d = await sale("2026-11-25", 1); // ₹1,050, ₹500 already there
    acc = (await account()).asCustomer!;
    expect(acc.bills.find((x) => x.id === d.id)).toMatchObject({ state: "part_paid", paid: 50_000, due: 55_000 });
    expect([acc.owed, acc.surplus]).toEqual([55_000, 0]);
  });

  it("a cancelled bill drops out and its money flows to the next bill", async () => {
    expect((await account()).asCustomer!.owed).toBe(55_000);
    await cancelSale(businessId, userId, a.id, { reason: "wrong party" });
    const acc = (await account()).asCustomer!;
    expect(acc.bills.find((x) => x.id === a.id)?.state).toBe("cancelled");
    // ₹2,100 freed: the ₹550 still due is cleared, ₹1,550 becomes surplus.
    // Paid in ₹6,800; active bills ₹3,150 + ₹1,050 + ₹1,050 = ₹5,250.
    expect([acc.owed, acc.surplus]).toEqual([0, 155_000]);
  });

  it("cancelling a receipt: kept as cancelled, opposite ledger entry, bills re-flow", async () => {
    const r = await receive(100_000, 0, "2026-11-26");
    const before = (await account()).asCustomer!;
    const cancelled = await cancelPayment(businessId, userId, r.id, { reason: "cheque returned" });
    expect(cancelled).toMatchObject({ status: "cancelled", cancelReason: "cheque returned" });
    const acc = (await account()).asCustomer!;
    expect(acc.surplus).toBe(before.surplus - 100_000);
    expect(acc.payments.find((p) => p.id === r.id)?.status).toBe("cancelled");
    expect(acc.lastPayment?.date).toBe("2026-11-20"); // the cancelled one does not count
    const rows = await db.select().from(ledgerEntries).where(eq(ledgerEntries.paymentId, r.id));
    expect(rows.map((x) => [x.entryType, x.debit, x.credit]).sort()).toEqual([
      ["cancel", 100_000, 0],
      ["payment_received", 0, 100_000],
    ]);
    expect(await code(cancelPayment(businessId, userId, r.id, { reason: "again" }))).toBe("ALREADY_CANCELLED");
  });

  it("statement: Busy-style running balance ends at owed - surplus", async () => {
    const acc = (await account()).asCustomer!;
    const last = acc.statement.at(-1)!;
    expect(last.balance).toBe(acc.owed - acc.surplus);
    let bal = 0;
    for (const row of acc.statement) {
      bal += row.debit - row.credit;
      expect(row.balance).toBe(bal);
    }
    const text = acc.statement.map((r) => r.particulars);
    expect(text).toContain("Receipt R-1/2026-27 (cash)");
    expect(text.indexOf("Kasar on receipt R-2/2026-27")).toBe(text.indexOf("Receipt R-2/2026-27 (cash)") + 1);
    expect(text.some((t) => t.startsWith("Cancelled sale bill"))).toBe(true);
    expect(text).toContain("Cancelled receipt R-4/2026-27");
  });

  it("bills sort newest first or oldest first", async () => {
    const newest = (await account(customerId, "newest")).asCustomer!.bills.map((x) => x.date);
    expect(newest).toEqual([...newest].sort().reverse());
    const oldest = (await account(customerId, "oldest")).asCustomer!.bills.map((x) => x.date);
    expect(oldest).toEqual([...oldest].sort());
  });

  it("receipt numbers are gap-free under parallel saves", async () => {
    await Promise.all(Array.from({ length: 6 }, () => receive(1_000)));
    const rows = await db
      .select({ s: payments.serial })
      .from(payments)
      .where(and(eq(payments.businessId, businessId), eq(payments.direction, "received")))
      .orderBy(asc(payments.serial));
    expect(rows.map((r) => r.s)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
  });

  it("refuses future dates, suppliers and zero amounts", async () => {
    expect(await code(receive(1_000, 0, "2099-01-01"))).toBe("FUTURE_DATE");
    expect(await code(receive(1_000, 0, "2026-11-20", supplierId))).toBe("NOT_A_CUSTOMER");
    expect(receivePaymentSchema.safeParse({ contactId: customerId, date: "2026-11-20", amount: 0, mode: "cash" }).success).toBe(false);
    expect(receivePaymentSchema.safeParse({ contactId: customerId, date: "2026-11-20", amount: 100, kasar: -1, mode: "cash" }).success).toBe(false);
    // Before the first bill is fine: it is surplus.
    const fresh = (await db.insert(contacts).values({ businessId, name: "NEW CUST", contactType: "customer", city: "Agra", stateCode: "09" }).returning())[0]!;
    await receive(7_000, 0, "2026-04-01", fresh.id);
    expect((await account(fresh.id)).asCustomer).toMatchObject({ owed: 0, surplus: 7_000 });
  });

  it("supplier: Paid on the form pays the full bill on the bill date", async () => {
    const p = await purchase("PAY-1", "upi");
    const acc = (await account(supplierId)).asSupplier!;
    const bill = acc.bills.find((x) => x.id === p.id)!;
    expect(bill).toMatchObject({ state: "paid", paid: p.grandTotal, due: 0 });
    expect(acc.payments[0]).toMatchObject({ date: "2026-11-05", amount: p.grandTotal, mode: "upi", invoiceId: p.id, billNo: "PAY-1" });
    expect(acc.owed).toBe(0);
    const doc = await getPurchase(businessId, p.id);
    expect(doc.payment).toMatchObject({ status: "active", amount: p.grandTotal, mode: "upi" });
  });

  it("supplier: Not paid, then Mark as paid (once only, even in parallel)", async () => {
    const p = await purchase("PAY-2");
    expect((await account(supplierId)).asSupplier).toMatchObject({ owed: p.grandTotal, oldestUnpaidDate: "2026-11-05" });
    expect(await code(markPurchasePaid(businessId, userId, p.id, { date: "2026-11-04", mode: "cash" }))).toBe("PAID_BEFORE_BILL");
    expect(await code(markPurchasePaid(businessId, userId, p.id, { date: "2026-11-05", mode: "cash" }).then(async (x) => {
      await cancelPayment(businessId, userId, x.id, { reason: "same-day check" });
    }))).toBe("OK"); // the bill date itself is fine
    const tries = await Promise.all([1, 2, 3].map(() => code(markPurchasePaid(businessId, userId, p.id, { date: "2026-11-10", mode: "cash" }))));
    expect(tries.sort()).toEqual(["ALREADY_PAID", "ALREADY_PAID", "OK"]);
    const acc = (await account(supplierId)).asSupplier!;
    expect(acc.owed).toBe(0);
    expect(acc.lastPayment).toMatchObject({ date: "2026-11-10", amount: p.grandTotal });
    expect(acc.statement.at(-1)!.balance).toBe(0);
  });

  it("a paid purchase cannot be cancelled until its payment is", async () => {
    const p = await purchase("PAY-3", "cash");
    expect(await code(cancelPurchase(businessId, userId, p.id, { reason: "x" }))).toBe("PURCHASE_PAID");
    const pay = (await account(supplierId)).asSupplier!.payments.find((x) => x.invoiceId === p.id)!;
    await cancelPayment(businessId, userId, pay.id, { reason: "paid by mistake" });
    expect((await account(supplierId)).asSupplier!.bills.find((x) => x.id === p.id)?.state).toBe("unpaid");
    await cancelPurchase(businessId, userId, p.id, { reason: "returned" });
    const acc = (await account(supplierId)).asSupplier!;
    expect(acc.bills.find((x) => x.id === p.id)?.state).toBe("cancelled");
    expect(await code(markPurchasePaid(businessId, userId, p.id, { date: "2026-11-10", mode: "cash" }))).toBe("BILL_CANCELLED");
    expect(acc.statement.at(-1)!.balance + acc.owed).toBe(0); // supplier side: credit = we owe
  });

  it("a 'both' party has two separate sections", async () => {
    await sale("2026-11-02", 1, bothId);
    await purchase("BOTH-1", undefined, bothId);
    const acc = await account(bothId);
    expect(acc.asCustomer).toMatchObject({ owed: 105_000 });
    expect(acc.asSupplier!.owed).toBeGreaterThan(0);
    expect(acc.asCustomer!.statement.every((r) => r.particulars.startsWith("Sale"))).toBe(true);
    expect(acc.asSupplier!.statement.every((r) => r.particulars.startsWith("Purchase"))).toBe(true);
    expect((await account(customerId)).asSupplier).toBeNull();
  });

  it("list dues match the party page", async () => {
    const dues = await duesFor(businessId, [customerId, supplierId, bothId]);
    for (const id of [customerId, bothId]) {
      const acc = (await account(id)).asCustomer!;
      expect(dues.get(id)).toMatchObject({ owed: acc.owed, surplus: acc.surplus, oldestUnpaidDate: acc.oldestUnpaidDate });
    }
    expect(dues.get(supplierId)?.supplierOwed).toBe((await account(supplierId)).asSupplier!.owed);
  });

  it("other firms cannot see or cancel these payments", async () => {
    const [pay] = await db.select().from(payments).where(eq(payments.businessId, businessId)).limit(1);
    expect(await code(cancelPayment(otherBusinessId, userId, pay!.id, { reason: "x" }))).toBe("PAYMENT_NOT_FOUND");
    expect(await code(getAccount(otherBusinessId, customerId))).toBe("CONTACT_NOT_FOUND");
    expect(await code(receivePayment(otherBusinessId, userId, receivePaymentSchema.parse({ contactId: customerId, date: "2026-11-20", amount: 100, mode: "cash" })))).toBe("CONTACT_NOT_FOUND");
  });
});
