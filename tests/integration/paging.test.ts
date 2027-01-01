// Paging, search and counts on every list, against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/paging.test.ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "../../src/db/connection.js";
import { businesses, contacts, items, users } from "../../src/db/schema/index.js";
import { createSale, listSales, salesOnDay, cancelSale } from "../../src/services/sale.service.js";
import { createPurchase, listPurchases } from "../../src/services/purchase.service.js";
import { listContacts } from "../../src/services/contact.service.js";
import { listItems } from "../../src/services/item.service.js";
import { receivePayment } from "../../src/services/payment.service.js";
import { getAccountPage } from "../../src/services/account.service.js";
import { parsePaging } from "../../src/core/paging.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { receivePaymentSchema } from "../../src/validators/payment.validator.js";

const run = process.env.INTEGRATION === "1";
const pg = (page: number, pageSize = 20) => parsePaging({ page: String(page), pageSize: String(pageSize) });

describe.skipIf(!run)("paging (Postgres)", () => {
  let businessId = "";
  let userId = "";
  let customerId = "";
  let otherCustomerId = "";
  let bothId = "";
  let itemId = "";
  const SALES = 45; // 3 pages of 20: 20 + 20 + 5

  beforeAll(async () => {
    const tag = randomUUID().replace(/-/g, "").slice(0, 13).toUpperCase();
    const [u] = await db.insert(users).values({ name: "Test", email: `${tag}@page.local`, passwordHash: "x" }).returning();
    const [b] = await db.insert(businesses).values({ name: "PAGE FIRM", gstin: `09${tag}`, stateCode: "09", address: "Agra" }).returning();
    userId = u!.id;
    businessId = b!.id;
    // 60 parties: PARTY 01..60. Every 3rd is a supplier, every 5th (not 3rd) is "both".
    const parties = Array.from({ length: 60 }, (_, i) => {
      const n = i + 1;
      const contactType = n % 3 === 0 ? ("supplier" as const) : n % 5 === 0 ? ("both" as const) : ("customer" as const);
      return { businessId, name: `PARTY ${String(n).padStart(2, "0")}`, contactType, city: n === 57 ? "Mathura" : "Agra", stateCode: "09" };
    });
    const rows = await db.insert(contacts).values(parties).returning();
    const byName = new Map(rows.map((r) => [r.name, r.id]));
    customerId = byName.get("PARTY 01")!;
    otherCustomerId = byName.get("PARTY 02")!;
    bothId = byName.get("PARTY 05")!;
    // 55 items; one has a design no. with % and _ in it.
    const its = await db
      .insert(items)
      .values(
        Array.from({ length: 55 }, (_, i) => ({
          businessId,
          description: `ITEM ${String(i + 1).padStart(2, "0")}`,
          hsnCode: "62114290",
          designNo: i === 54 ? "D-10%_X" : `D-${i + 1}`,
          unit: "PCS",
          stockQty: 10_000,
        })),
      )
      .returning();
    itemId = its[0]!.id;
    // 45 sales to PARTY 01, one a day from 1 Nov; then 1 sale to PARTY 02 on 25 Nov.
    for (let i = 0; i < SALES; i++) {
      const date = new Date(Date.UTC(2026, 10, 1 + (i % 30))).toISOString().slice(0, 10);
      await createSale(businessId, userId, createSaleSchema.parse({ date, billedToContactId: customerId, lines: [{ itemId, qty: 1, rate: 100_000 }] }));
    }
    await createSale(businessId, userId, createSaleSchema.parse({ date: "2026-11-25", billedToContactId: otherCustomerId, lines: [{ itemId, qty: 2, rate: 100_000 }] }));
    // 3 purchases from the "both" party.
    for (const no of ["SUP-1", "SUP-2", "SUP-3"]) {
      await createPurchase(
        businessId,
        userId,
        createPurchaseSchema.parse({ date: "2026-11-05", supplierContactId: bothId, supplierInvoiceNo: no, lines: [{ kind: "item", itemId, qtyMilli: 1_000, rate: 50_000 }] }),
      );
    }
  });

  afterAll(async () => {
    await db.$client.end();
  });

  it("bills: 46 in total, pages of 20, 20 + 20 + 6, no row twice", async () => {
    const pages = await Promise.all([1, 2, 3].map((n) => listSales(businessId, { search: undefined, order: "newest", paging: pg(n) })));
    expect(pages.map((p) => p.rows.length)).toEqual([20, 20, 6]);
    expect(pages.every((p) => p.total === SALES + 1)).toBe(true);
    const ids = pages.flatMap((p) => p.rows.map((r) => r.id));
    expect(new Set(ids).size).toBe(SALES + 1);
  });

  it("no pageSize asked: every list gives 20 rows, with the total over all", async () => {
    const paging = parsePaging({});
    const q = { search: undefined, order: "newest" as const, paging };
    const [bills, parties, its, sales, statement] = await Promise.all([
      listSales(businessId, q),
      listContacts(businessId, undefined, paging),
      listItems(businessId, undefined, paging),
      getAccountPage(businessId, customerId, { tab: "sales", order: "newest", paging }),
      getAccountPage(businessId, customerId, { tab: "statement", order: "oldest", paging }),
    ]);
    const shown = [bills, parties, its, sales.list, statement.list].map((l) => [l.rows.length, l.total]);
    expect(shown).toEqual([[20, 46], [20, 60], [20, 55], [20, 45], [20, 45]]);
  });

  it("bills: newest first and oldest first cover every bill, in opposite order", async () => {
    const newest = await listSales(businessId, { search: undefined, order: "newest", paging: pg(1, 100) });
    const oldest = await listSales(businessId, { search: undefined, order: "oldest", paging: pg(1, 100) });
    expect(newest.rows.map((r) => r.id)).toEqual([...oldest.rows].reverse().map((r) => r.id));
    expect(oldest.rows[0]!.date <= oldest.rows.at(-1)!.date).toBe(true);
  });

  it("bills: search runs over every bill, not just page 1", async () => {
    // PARTY 02's one bill is not the newest; search still finds it, total 1.
    const p = await listSales(businessId, { search: "party 02", order: "newest", paging: pg(1) });
    expect(p.total).toBe(1);
    expect(p.rows[0]!.billedToName).toBe("PARTY 02");
    // The oldest bill, found by number from page 1 of a search.
    const oldest = (await listSales(businessId, { search: undefined, order: "oldest", paging: pg(1, 1) })).rows[0]!;
    const found = await listSales(businessId, { search: oldest.invoiceNo!, order: "newest", paging: pg(1) });
    expect(found.rows.map((r) => r.id)).toContain(oldest.id);
  });

  it("bills today counts every active bill that day, not one page", async () => {
    // 25 Nov: PARTY 01 has bills #25 (i=24) at ₹1,050, PARTY 02 one at ₹2,100.
    expect(await salesOnDay(businessId, "2026-11-25")).toEqual({ count: 2, total: 105_000 + 210_000 });
    const p02 = (await listSales(businessId, { search: "PARTY 02", order: "newest", paging: pg(1) })).rows[0]!;
    await cancelSale(businessId, userId, p02.id, { reason: "test" });
    expect(await salesOnDay(businessId, "2026-11-25")).toEqual({ count: 1, total: 105_000 });
  });

  it("purchases: paged with total and search", async () => {
    const p = await listPurchases(businessId, { search: undefined, order: "newest", paging: pg(1, 2) });
    expect([p.rows.length, p.total]).toEqual([2, 3]);
    const s = await listPurchases(businessId, { search: "sup-3", order: "newest", paging: pg(1) });
    expect(s.rows.map((r) => r.supplierInvoiceNo)).toEqual(["SUP-3"]);
  });

  it("customers: A to Z over pages; type filter and search run on the server", async () => {
    const [p1, p3] = await Promise.all([listContacts(businessId, undefined, pg(1)), listContacts(businessId, undefined, pg(3))]);
    expect([p1.total, p1.rows[0]!.name, p3.rows.at(-1)!.name]).toEqual([60, "PARTY 01", "PARTY 60"]);
    // Suppliers: every 3rd (20) + "both" that are not every 3rd (5, 10, 20, 25, 35, 40, 50, 55 = 8) = 28.
    const sup = await listContacts(businessId, undefined, pg(1, 100), "suppliers");
    expect(sup.total).toBe(28);
    expect(sup.rows.every((c) => c.contactType !== "customer")).toBe(true);
    // Customers: 60 - 20 suppliers = 40 (includes the 8 "both").
    expect((await listContacts(businessId, undefined, pg(1), "customers")).total).toBe(40);
    // City search finds PARTY 57, which sits on the last page.
    expect((await listContacts(businessId, "mathura", pg(1))).rows.map((c) => c.name)).toEqual(["PARTY 57"]);
  });

  it("items: total, last page, and % _ in a search are matched as typed", async () => {
    const p = await listItems(businessId, undefined, pg(3));
    expect([p.total, p.rows.length]).toEqual([55, 15]);
    const s = await listItems(businessId, "10%_", pg(1));
    expect(s.rows.map((i) => i.designNo)).toEqual(["D-10%_X"]);
  });

  it("party page: summary over every bill, one page of sales, newest or oldest", async () => {
    await receivePayment(businessId, userId, receivePaymentSchema.parse({ contactId: customerId, date: "2026-12-01", amount: 105_000 * 40, mode: "cash" }));
    const p3 = await getAccountPage(businessId, customerId, { tab: "sales", order: "newest", paging: pg(3) });
    expect(p3.tab).toBe("sales");
    expect([p3.list.rows.length, p3.list.total]).toEqual([5, SALES]);
    // ₹1,050 × 45 = ₹47,250 billed, ₹42,000 received → ₹5,250 owed, the 5 newest bills.
    expect(p3.asCustomer).toMatchObject({ owed: 105_000 * 5, billCount: SALES });
    expect(p3.asCustomer!.unpaidBills).toHaveLength(5);
    const dates = p3.asCustomer!.unpaidBills.map((b) => b.date);
    expect(dates).toEqual([...dates].sort()); // oldest first, for Receive payment
    const oldest = await getAccountPage(businessId, customerId, { tab: "sales", order: "oldest", paging: pg(1) });
    const newest = await getAccountPage(businessId, customerId, { tab: "sales", order: "newest", paging: pg(3) });
    expect(oldest.list.rows[0]!.date <= newest.list.rows.at(-1)!.date).toBe(true);
    expect(oldest.asCustomer!.owed).toBe(newest.asCustomer!.owed);
  });

  it("party page statement: paged, totals and closing over every line", async () => {
    const s1 = await getAccountPage(businessId, customerId, { tab: "statement", order: "oldest", paging: pg(1) });
    expect(s1.list.total).toBe(SALES + 1); // 45 bills + 1 receipt
    expect(s1.totals).toEqual({ opening: 0, debit: 105_000 * SALES, credit: 105_000 * 40, closing: 105_000 * 5 });
    // Newest first: the receipt is on page 1 with its payment, for the Cancel button.
    const n1 = await getAccountPage(businessId, customerId, { tab: "statement", order: "newest", paging: pg(1) });
    expect(n1.list.rows[0]).toMatchObject({ credit: 105_000 * 40, balance: 105_000 * 5 });
    expect(n1.payments).toHaveLength(1);
    // Print: the whole statement at once.
    const all = await getAccountPage(businessId, customerId, { tab: "statement", order: "oldest", paging: pg(1), all: true });
    expect(all.list.rows).toHaveLength(SALES + 1);
  });

  it("party page: a 'both' party has all three tabs; the statement side is chosen", async () => {
    const pur = await getAccountPage(businessId, bothId, { tab: "purchases", order: "newest", paging: pg(1) });
    // No GSTIN on the supplier, so no GST: 3 × ₹500 = ₹1,500.
    expect([pur.tab, pur.list.total, pur.asSupplier!.owed]).toEqual(["purchases", 3, 3 * 50_000]);
    const st = await getAccountPage(businessId, bothId, { tab: "statement", side: "supplier", order: "oldest", paging: pg(1) });
    expect([st.side, st.list.total]).toEqual(["supplier", 3]);
    // A plain customer asking for purchases falls back to Sales bills.
    const fb = await getAccountPage(businessId, customerId, { tab: "purchases", order: "newest", paging: pg(1) });
    expect([fb.tab, fb.asSupplier]).toEqual(["sales", null]);
  });
});
