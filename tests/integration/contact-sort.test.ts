// Customers list sorting, against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/contact-sort.test.ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../src/db/connection.js";
import { contacts } from "../../src/db/schema/index.js";
import { parsePaging, type ContactSort } from "../../src/core/paging.js";
import { monthRange, todayInIndia } from "../../src/core/payments.js";
import { duesFor } from "../../src/services/account.service.js";
import { listContacts, type ContactFilter } from "../../src/services/contact.service.js";
import { setOpening } from "../../src/services/opening.service.js";
import { cancelPayment, payOpening, receivePayment } from "../../src/services/payment.service.js";
import { cancelPurchase, createPurchase } from "../../src/services/purchase.service.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { payOpeningSchema, receivePaymentSchema } from "../../src/validators/payment.validator.js";
import { makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("customers list sorting (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  const id: Record<string, string> = {};
  const today = todayInIndia();
  const lastMonth = new Date(Date.parse(monthRange(today).from) - 86_400_000).toISOString().slice(0, 10);
  let billNo = 0;

  // No GSTIN on the suppliers: a purchase of ₹500 is ₹500. A sale of ₹1,000 is ₹1,050 with GST.
  const sell = (name: string, date = today) =>
    createSale(f.businessId, f.userId, createSaleSchema.parse({ date, billedToContactId: id[name], lines: [{ itemId: f.itemId, qty: 1, rate: 100_000 }] }));
  const buy = (name: string, date = today, paid?: { mode: "cash" }) =>
    createPurchase(
      f.businessId,
      f.userId,
      createPurchaseSchema.parse({ date, supplierContactId: id[name], supplierInvoiceNo: `S-${++billNo}`, lines: [{ kind: "item", itemId: f.itemId, qtyMilli: 1_000, rate: 50_000 }], paid }),
    );
  const receive = (name: string, amount: number, kasar = 0) =>
    receivePayment(f.businessId, f.userId, receivePaymentSchema.parse({ contactId: id[name], date: today, amount, kasar, mode: "cash" }));
  const list = (sort: ContactSort, filter: ContactFilter = "all", page = 1, pageSize = 100) =>
    listContacts(f.businessId, "zz", parsePaging({ page: String(page), pageSize: String(pageSize) }), filter, sort);
  const names = async (...a: Parameters<typeof list>) => (await list(...a)).rows.map((r) => r.name.replace("ZZ ", ""));

  beforeAll(async () => {
    f = await makeFirm(1_000);
    const make = { A: "customer", B: "customer", C: "customer", D: "both", E: "supplier", F: "supplier" } as const;
    const rows = await db
      .insert(contacts)
      .values(Object.entries(make).map(([n, contactType]) => ({ businessId: f.businessId, name: `ZZ ${n}`, contactType, city: "Agra", stateCode: "09" })))
      .returning();
    for (const r of rows) id[r.name.replace("ZZ ", "")] = r.id;

    // A: 1 bill this month, 3 last month: owes ₹4,200.
    await sell("A");
    for (let k = 0; k < 3; k++) await sell("A", lastMonth);
    // B: 3 bills this month, 1 more cancelled; paid ₹3,000 + ₹50 kasar of ₹3,150: owes ₹100. A cancelled receipt does not count.
    for (let k = 0; k < 3; k++) await sell("B");
    await cancelSale(f.businessId, f.userId, (await sell("B")).id, { reason: "test" });
    await receive("B", 300_000, 5_000);
    await cancelPayment(f.businessId, f.userId, (await receive("B", 10_000)).id, { reason: "test" });
    // C: an advance of ₹500, no bills: owes nothing.
    await receive("C", 50_000);
    // D (both): 1 sale ₹1,050 + opening ₹9,000 as customer; 3 purchases as supplier, 1 paid: we owe ₹1,000.
    await setOpening(f.businessId, f.userId, id.D!, { side: "customer", amount: 900_000, asOn: "2026-10-01" });
    await sell("D");
    await buy("D");
    await buy("D");
    await buy("D", today, { mode: "cash" });
    // E: opening ₹2,000, ₹600 of it paid, 1 cancelled purchase: we owe ₹1,400.
    await setOpening(f.businessId, f.userId, id.E!, { side: "supplier", amount: 200_000, asOn: "2026-10-01" });
    await payOpening(f.businessId, f.userId, payOpeningSchema.parse({ contactId: id.E, date: today, amount: 60_000, mode: "cash" }));
    await cancelPurchase(f.businessId, f.userId, (await buy("E")).id, { reason: "test" });
    // F: 1 purchase: we owe ₹500.
    await buy("F");
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("name: A to Z", async () => {
    expect(await names("name")).toEqual(["A", "B", "C", "D", "E", "F"]);
  });

  it("most bills this month: active bills only, last month left out; ties A to Z", async () => {
    const { rows } = await list("bills");
    expect(rows.map((r) => [r.name, r.billsThisMonth])).toEqual([["ZZ D", 4], ["ZZ B", 3], ["ZZ A", 1], ["ZZ F", 1], ["ZZ C", 0], ["ZZ E", 0]]);
  });

  it("bills: sale bills on the Customers tab, purchases on the Suppliers tab", async () => {
    expect((await list("bills", "customers")).rows.map((r) => [r.name, r.billsThisMonth])).toEqual([["ZZ B", 3], ["ZZ A", 1], ["ZZ D", 1], ["ZZ C", 0]]);
    expect((await list("bills", "suppliers")).rows.map((r) => [r.name, r.billsThisMonth])).toEqual([["ZZ D", 3], ["ZZ F", 1], ["ZZ E", 0]]);
  });

  it("owes us most: opening balance, payments and kasar counted; an advance is not a debt", async () => {
    expect(await names("owes_us")).toEqual(["D", "A", "B", "C", "E", "F"]); // ₹10,050, ₹4,200, ₹100, then nothing
  });

  it("we owe most: unpaid purchases and what is left of the opening balance", async () => {
    expect(await names("we_owe")).toEqual(["E", "D", "F", "A", "B", "C"]); // ₹1,400, ₹1,000, ₹500, then nothing
  });

  it("the order matches the amounts the list shows", async () => {
    const dues = await duesFor(f.businessId, Object.values(id));
    for (const [sort, key] of [["owes_us", "owed"], ["we_owe", "supplierOwed"]] as const) {
      const shown = (await list(sort)).rows.map((r) => dues.get(r.id)![key]);
      expect(shown).toEqual([...shown].sort((a, b) => b - a));
      expect(shown[0]).toBeGreaterThan(0);
    }
  });

  it("works across pages: pages of 2 joined are the whole order", async () => {
    for (const sort of ["name", "bills", "owes_us", "we_owe"] as const) {
      const pages = [...(await names(sort, "all", 1, 2)), ...(await names(sort, "all", 2, 2)), ...(await names(sort, "all", 3, 2))];
      expect(pages).toEqual(await names(sort));
    }
  });
});
