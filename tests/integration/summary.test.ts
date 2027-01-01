// The Summary page against a real Postgres, over HTTP. Opt-in, see payments.test.ts for how to run.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../src/db/connection.js";
import { contacts } from "../../src/db/schema/index.js";
import { setGstOpening } from "../../src/services/gst-opening.service.js";
import { cancelPayment, receivePayment } from "../../src/services/payment.service.js";
import { cancelPurchase, createPurchase } from "../../src/services/purchase.service.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { getYear, listYears } from "../../src/services/summary.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { receivePaymentSchema } from "../../src/validators/payment.validator.js";
import { makeFirm } from "./helpers.js";
import { join, startHttp } from "./http.js";

type Bill = { id: string; docType: string; date: string; billNo: string; taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; total: number };
const add = (rows: Record<string, number>[], k: string) => rows.reduce((s, r) => s + r[k]!, 0);

describe.skipIf(process.env.INTEGRATION !== "1")("business summary (Postgres)", () => {
  let http: Awaited<ReturnType<typeof startHttp>>;
  let f: Awaited<ReturnType<typeof makeFirm>>;
  let owner: { userId: string; businessId: string };
  let delhiId = "";
  let n = 0;

  const get = async (path: string, who = owner) => {
    const r = await http.call(who, "GET", `/summary${path}`);
    expect(r.status, JSON.stringify(r.json?.error)).toBe(200);
    return r.json;
  };
  const sell = (date: string, rate: number, qty = 1, to = f.customerId) =>
    createSale(f.businessId, f.userId, createSaleSchema.parse({ date, billedToContactId: to, lines: [{ itemId: f.itemId, qty, rate }] }));
  const buy = (date: string, rate: number, gstRateBp = 500, paid = false) =>
    createPurchase(
      f.businessId,
      f.userId,
      createPurchaseSchema.parse({
        date,
        supplierContactId: f.supplierId,
        supplierInvoiceNo: `S-${++n}`,
        lines: [{ kind: "free", description: "THREAD", hsnCode: "5508", unit: "KG", qtyMilli: 1000, rate, gstRateBp }],
        ...(paid ? { paid: { mode: "cash" } } : {}),
      }),
    );
  const receive = (date: string, amount: number, kasar = 0) =>
    receivePayment(f.businessId, f.userId, receivePaymentSchema.parse({ contactId: f.customerId, date, amount, kasar, mode: "cash" }));

  beforeAll(async () => {
    http = await startHttp();
    f = await makeFirm(10_000);
    owner = await join(f.businessId, "owner", f.userId);
    const [delhi] = await db.insert(contacts).values({ businessId: f.businessId, name: "DELHI MART", contactType: "customer", city: "Delhi", stateCode: "07" }).returning();
    delhiId = delhi!.id;
    await sell("2026-03-31", 100_000); // the year before: ₹1,050
    await sell("2026-04-01", 100_000); // ₹1,000 + C₹25 + S₹25
    await sell("2026-04-30", 100_000, 2, delhiId); // ₹2,000 + I₹100
    await sell("2026-04-30", 300_000); // 18%: ₹3,000 + C₹270 + S₹270
    await sell("2026-12-31", 33_333, 3); // part rupees: round off is not 0
    await buy("2026-04-15", 80_000, 500, true); // ₹800 + C₹20 + S₹20, paid ₹840
    await buy("2026-07-01", 50_000, 1800); // ₹500 + C₹45 + S₹45
    await receive("2026-05-10", 90_000, 10_000); // ₹900 in hand, ₹100 kasar
    // none of these may count
    await cancelSale(f.businessId, f.userId, (await sell("2026-04-10", 700_000)).id, { reason: "wrong" });
    await cancelPurchase(f.businessId, f.userId, (await buy("2026-04-10", 700_000)).id, { reason: "wrong" });
    await cancelPayment(f.businessId, f.userId, (await receive("2026-04-10", 70_000)).id, { reason: "wrong" });
  });
  afterAll(async () => {
    await http.stop();
    await db.$client.end();
  });

  it("years: newest first, 31 March and 1 April in different years, cancelled left out", async () => {
    const { years, total } = await listYears(f.businessId, "2026-12-15");
    expect(years.map((y) => y.fy)).toEqual(["2026-27", "2025-26"]);
    expect(years[1]).toEqual({ fy: "2025-26", sales: 105_000, purchases: 0, received: 0, paid: 0, gstCollected: 5_000, gstPaid: 0 });
    expect(total.sales).toBe(years[0]!.sales + years[1]!.sales);
    // 1 April 2027, no bill yet: the new year is there, for the credit carried into it.
    expect((await listYears(f.businessId, "2027-04-01")).years.map((y) => y.fy)).toEqual(["2027-28", "2026-27", "2025-26"]);
  });

  it("April by hand", async () => {
    const y = await get("/years/2026-27");
    // sales 1,050 + 2,100 + 3,540; GST 50 + 100 + 540; purchase 840 with GST 40, paid 840
    expect(y.months[0]).toEqual({ month: "2026-04", sales: 669_000, purchases: 84_000, received: 0, paid: 84_000, gstCollected: 69_000, gstPaid: 4_000 });
    expect(y.months[1]).toMatchObject({ month: "2026-05", received: 90_000, sales: 0 }); // kasar left out
    expect(y.months).toHaveLength(12);
  });

  it("months add up to the quarters, the year, the years list, and the bills themselves", async () => {
    const y = await get("/years/2026-27");
    const { years } = await get("/years");
    const { fy: _fy, ...listed } = years.find((x: { fy: string }) => x.fy === "2026-27");
    expect(y.total).toEqual(listed);
    for (const k of Object.keys(y.total)) {
      expect(add(y.months, k), k).toBe(y.total[k]);
      expect(add(y.quarters, k), k).toBe(y.total[k]);
    }
    const whole = await get("/years/2026-27/periods/year?all=1");
    const of = (docType: string) => (whole.bills.rows as Bill[]).filter((b) => b.docType === docType);
    expect(add(of("sale"), "total")).toBe(y.total.sales);
    expect(add(of("purchase"), "total")).toBe(y.total.purchases);
    expect(add(of("sale"), "cgst") + add(of("sale"), "sgst") + add(of("sale"), "igst")).toBe(y.total.gstCollected);
    for (const m of [...y.months, ...y.quarters]) {
      const p = await get(`/years/2026-27/periods/${m.month ?? m.quarter}`);
      expect([p.sales.total, p.purchases.total]).toEqual([m.sales, m.purchases]);
    }
  });

  it("one month split by GST rate, and the split adds up to the bills", async () => {
    const p = await get("/years/2026-27/periods/2026-04");
    expect(p.sales.rates).toEqual([
      { gstRateBp: 500, taxable: 300_000, cgst: 2_500, sgst: 2_500, igst: 10_000 },
      { gstRateBp: 1800, taxable: 300_000, cgst: 27_000, sgst: 27_000, igst: 0 },
    ]);
    expect(p.purchases.rates).toEqual([{ gstRateBp: 500, taxable: 80_000, cgst: 2_000, sgst: 2_000, igst: 0 }]);
    const dec = await get("/years/2026-27/periods/2026-12");
    expect(dec.sales.roundOff).not.toBe(0);
    for (const s of [p.sales, p.purchases, dec.sales]) {
      for (const k of ["taxable", "cgst", "sgst", "igst"]) expect(add(s.rates, k)).toBe(s[k]);
      expect(s.taxable + s.cgst + s.sgst + s.igst + s.roundOff).toBe(s.total);
    }
  });

  it("the month's bills: order, kind, 20 a page, and all=1", async () => {
    const p = await get("/years/2026-27/periods/2026-04?sort=oldest");
    expect(p.bills.rows.map((b: Bill) => [b.date, b.docType])).toEqual([
      ["2026-04-01", "sale"],
      ["2026-04-15", "purchase"],
      ["2026-04-30", "sale"],
      ["2026-04-30", "sale"],
    ]);
    expect((await get("/years/2026-27/periods/2026-04?type=purchases")).bills).toMatchObject({ total: 1, pageSize: 20 });
    const ids = async (q: string) => (await get(`/years/2026-27/periods/2026-04?${q}`)).bills.rows.map((b: Bill) => b.id);
    const pages = [...(await ids("pageSize=3")), ...(await ids("pageSize=3&page=2"))];
    expect(pages).toEqual(await ids("all=1"));
    expect(new Set(pages).size).toBe(4);
  });

  it("the CA's file: every bill, oldest first, and every sheet agrees with the screen", async () => {
    for (const period of ["2026-04", "q3", "year"]) {
      const x = await get(`/years/2026-27/periods/${period}/export`);
      const screen = await get(`/years/2026-27/periods/${period}`);
      expect([x.sales, x.purchases]).toEqual([screen.sales, screen.purchases]);
      expect([x.saleBills.length, x.purchaseBills.length]).toEqual([screen.sales.bills, screen.purchases.bills]);
      for (const k of ["taxable", "cgst", "sgst", "igst"]) {
        expect(add(x.saleBills, k)).toBe(screen.sales[k]);
        expect(add(x.purchaseBills, k)).toBe(screen.purchases[k]);
        expect(add(x.hsn, k)).toBe(screen.sales[k]);
      }
      expect([add(x.saleBills, "total"), add(x.purchaseBills, "total")]).toEqual([screen.sales.total, screen.purchases.total]);
      const dates = x.saleBills.map((b: Bill) => b.date);
      expect(dates).toEqual([...dates].sort());
    }
    const april = await get("/years/2026-27/periods/2026-04/export");
    expect(april.hsn).toEqual([
      { hsnCode: "62114290", gstRateBp: 500, taxable: 300_000, cgst: 2_500, sgst: 2_500, igst: 10_000, quantities: [{ unit: "PCS", qty: 3 }] },
      { hsnCode: "62114290", gstRateBp: 1800, taxable: 300_000, cgst: 27_000, sgst: 27_000, igst: 0, quantities: [{ unit: "PCS", qty: 1 }] },
    ]);
    const year = await get("/years/2026-27");
    expect(april.gst).toEqual(year.gst.rows.slice(0, 1));
  });

  it("more than one page of bills: the file and Print have them all", async () => {
    const o = await makeFirm(10_000);
    const who = await join(o.businessId, "owner", o.userId);
    const sale = createSaleSchema.parse({ date: "2026-06-05", billedToContactId: o.customerId, lines: [{ itemId: o.itemId, qty: 1, rate: 12_345 }] });
    for (let k = 0; k < 45; k++) await createSale(o.businessId, o.userId, sale);
    const p = await get("/years/2026-27/periods/2026-06", who);
    expect([p.bills.rows.length, p.bills.total]).toEqual([20, 45]);
    const print = await get("/years/2026-27/periods/2026-06?all=1", who);
    const x = await get("/years/2026-27/periods/2026-06/export", who);
    expect([print.bills.rows.length, x.saleBills.length]).toEqual([45, 45]);
    expect(x.saleBills.map((b: Bill) => b.billNo)).toEqual(Array.from({ length: 45 }, (_, k) => `${k + 1}/2026-27`));
    expect(add(x.saleBills, "total")).toBe(p.sales.total);
  });

  it("bad addresses are a 400", async () => {
    for (const path of ["/years/2026", "/years/2026-27/periods/2027-04", "/years/2026-27/periods/q9", "/years/2026-27/periods/year?type=x", "/years/2026-27/periods/year?sort=x"]) {
      expect((await http.call(owner, "GET", `/summary${path}`)).status).toBe(400);
    }
  });

  it("GST to pay: from the first bill, then from the opening credit, carried into the next year", async () => {
    const first = await getYear(f.businessId, "2026-27", "2026-12-15");
    expect([first.gst.startsIn, first.gst.opening, first.gst.rows.length]).toEqual(["2026-03", null, 9]);
    // March 2026: C25 S25 collected, no credit -> all cash, nothing carried into April
    expect(first.gst.rows[0]).toMatchObject({
      month: "2026-04",
      carriedIn: { cgst: 0, sgst: 0, igst: 0 },
      collected: { cgst: 29_500, sgst: 29_500, igst: 10_000 },
      cash: { cgst: 27_500, sgst: 27_500, igst: 10_000 },
    });
    // July's purchase credit (C45 S45) waits for December: 1,000 less 1 paisa at 5% = C25 S25
    expect(first.gst.rows.at(-1)).toMatchObject({ month: "2026-12", cash: { cgst: 0, sgst: 0 }, carried: { cgst: 2_000, sgst: 2_000, igst: 0 } });
    const next = await getYear(f.businessId, "2027-28", "2027-04-10");
    expect(next.gst.rows.map((r) => [r.month, r.carriedIn.cgst])).toEqual([["2027-04", 2_000]]);

    await setGstOpening(f.businessId, f.userId, { month: "2026-05", cgst: 100, sgst: 0, igst: 0 });
    const opened = await getYear(f.businessId, "2026-27", "2026-12-15");
    expect(opened.gst.rows[0]).toMatchObject({ month: "2026-05", carriedIn: { cgst: 100, sgst: 0, igst: 0 } });
    expect(opened.months[0]!.sales).toBe(669_000); // the sales tables still show April
    expect((await getYear(f.businessId, "2025-26", "2026-12-15")).gst.rows).toEqual([]);
    await setGstOpening(f.businessId, f.userId, null);
  });

  it("staff get a 403 everywhere, no login a 401", async () => {
    const staff = await join(f.businessId, "staff");
    for (const path of ["/years", "/years/2026-27", "/years/2026-27/periods/year", "/years/2026-27/periods/year/export", "/years/bad"]) {
      expect((await http.call(staff, "GET", `/summary${path}`)).status).toBe(403);
      expect((await http.call(null, "GET", `/summary${path}`)).status).toBe(401);
    }
  });

  it("one firm never sees another's numbers", async () => {
    const o = await makeFirm(10);
    const stranger = await join(o.businessId, "owner", o.userId);
    expect(await get("/years", stranger)).toMatchObject({ years: [], total: { sales: 0 } });
    const y = await get("/years/2026-27", stranger);
    expect([y.total.sales, y.total.received, y.gst.rows]).toEqual([0, 0, []]);
    const p = await get("/years/2026-27/periods/year?all=1", stranger);
    expect([p.sales.total, p.sales.rates, p.bills.rows]).toEqual([0, [], []]);
    const x = await get("/years/2026-27/periods/year/export", stranger);
    expect([x.saleBills, x.purchaseBills, x.hsn, x.gst]).toEqual([[], [], [], []]);
    expect((await http.call({ ...stranger, businessId: f.businessId }, "GET", "/summary/years")).status).toBe(403);
    // and its own bill does not leak into ours
    const before = (await get("/years")).total.sales;
    await createSale(o.businessId, o.userId, createSaleSchema.parse({ date: "2026-04-01", billedToContactId: o.customerId, lines: [{ itemId: o.itemId, qty: 1, rate: 100_000 }] }));
    expect((await get("/years")).total.sales).toBe(before);
  });
});
