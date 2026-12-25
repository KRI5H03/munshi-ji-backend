// Statement for a date range. Opt-in, see payments.test.ts for how to run.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../src/db/connection.js";
import { getAccountPage, type StatementRow } from "../../src/services/account.service.js";
import { createBank } from "../../src/services/bank.service.js";
import { setOpening } from "../../src/services/opening.service.js";
import { payOpening, receivePayment } from "../../src/services/payment.service.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { createSaleSchema } from "../../src/validators/invoice.validator.js";
import { makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("statement (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  const statement = async (from: string, to: string, contactId = f.customerId, page = 1, pageSize = 50) => {
    const a = await getAccountPage(f.businessId, contactId, { tab: "statement", order: "oldest", range: { from, to }, paging: { page, pageSize, offset: (page - 1) * pageSize } });
    return { ...a, rows: a.list.rows as StatementRow[] };
  };
  beforeAll(async () => {
    f = await makeFirm(100);
    const hdfc = await createBank(f.businessId, { name: "HDFC BANK" });
    await setOpening(f.businessId, f.userId, f.customerId, { side: "customer", amount: 500_000, asOn: "2026-04-01" });
    const sell = (date: string) =>
      createSale(f.businessId, f.userId, createSaleSchema.parse({ date, billedToContactId: f.customerId, lines: [{ itemId: f.itemId, qty: 1, rate: 100_000 }, { itemId: f.itemId, qty: 1, rate: 100_000 }] })); // ₹2,100
    await sell("2026-04-01");
    const wrong = await sell("2026-06-10");
    await cancelSale(f.businessId, f.userId, wrong.id, { reason: "wrong rate" });
    await receivePayment(f.businessId, f.userId, { contactId: f.customerId, date: "2026-07-01", amount: 300_000, kasar: 1_000, mode: "upi", bankId: hdfc.id, note: "by Ramesh" });
    await setOpening(f.businessId, f.userId, f.supplierId, { side: "supplier", amount: 900_000, asOn: "2026-05-01" });
    await payOpening(f.businessId, f.userId, { contactId: f.supplierId, date: "2026-08-01", amount: 200_000, mode: "cash" });
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("this year: opening row, then every column of every row", async () => {
    const s = await statement("2026-04-01", "2027-03-31");
    expect(s.totals).toEqual({ opening: 500_000, debit: 420_000, credit: 511_000, closing: 409_000 });
    expect(s.rows.map((r) => [r.date, r.type, r.billNo, r.details, r.debit, r.credit, r.balance])).toEqual([
      ["2026-04-01", "sale", "1/2026-27", "KURTA", 210_000, 0, 710_000],
      ["2026-06-10", "sale", "2/2026-27", "KURTA", 210_000, 0, 920_000],
      ["2026-06-10", "cancel", "2/2026-27", "Bill cancelled: wrong rate", 0, 210_000, 710_000],
      ["2026-07-01", "receipt", "R-1/2026-27", "UPI, HDFC BANK, by Ramesh", 0, 300_000, 410_000],
      ["2026-07-01", "kasar", "R-1/2026-27", "Written off", 0, 1_000, 409_000],
    ]);
    expect(s.asCustomer!.owed).toBe(409_000); // closing = what the summary card says
  });
  it("a later start date rolls everything older into the opening row", async () => {
    const s = await statement("2026-06-11", "2026-06-30");
    expect([s.totals, s.rows]).toEqual([{ opening: 710_000, debit: 0, credit: 0, closing: 710_000 }, []]);
  });
  it("paged: balances and totals are for the whole range", async () => {
    const s = await statement("2026-04-01", "2027-03-31", f.customerId, 2, 3);
    expect(s.rows.map((r) => r.balance)).toEqual([410_000, 409_000]);
    expect(s.totals!.closing).toBe(409_000);
  });
  it("supplier: opening is Cr, a part payment is Dr and says what it is for", async () => {
    const s = await statement("2026-04-01", "2027-03-31", f.supplierId);
    expect(s.rows.map((r) => [r.type, r.details, r.balance])).toEqual([
      ["opening", "Owed before this day", -900_000],
      ["payment", "Towards opening balance, Cash", -700_000],
    ]);
    expect(s.totals).toEqual({ opening: 0, debit: 200_000, credit: 900_000, closing: -700_000 });
  });
});
