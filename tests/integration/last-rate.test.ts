// Last rate, and one form = one bill, against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/last-rate.test.ts
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../src/db/connection.js";
import { items } from "../../src/db/schema/index.js";
import { getItem } from "../../src/services/item.service.js";
import { cancelSale, createSale, lastRates, listSales } from "../../src/services/sale.service.js";
import { createPurchase } from "../../src/services/purchase.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { parsePaging } from "../../src/core/paging.js";
import { codeOf, makeFirm } from "./helpers.js";

const run = process.env.INTEGRATION === "1";

describe.skipIf(!run)("fast billing (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  beforeEach(async () => {
    f = await makeFirm(100);
  });
  afterAll(async () => {
    await db.$client.end();
  });

  const input = (date: string, rates: number[], more = {}) =>
    createSaleSchema.parse({ date, billedToContactId: f.customerId, lines: rates.map((rate) => ({ itemId: f.itemId, qty: 1, rate })), ...more });
  const sell = (date: string, rates: number[], more = {}) => createSale(f.businessId, f.userId, input(date, rates, more));
  const last = (customerId = f.customerId, businessId = f.businessId) => lastRates(businessId, customerId, [f.itemId]);
  const billCount = async () => (await listSales(f.businessId, { search: undefined, order: "newest", paging: parsePaging({}) })).total;

  it("newest date wins, even when an older bill is saved later", async () => {
    await sell("2026-12-10", [90_000]);
    await sell("2026-12-01", [70_000]);
    expect(await last()).toEqual([{ itemId: f.itemId, rate: 90_000, date: "2026-12-10" }]);
  });

  it("same date: the one saved last; twice on that bill: the lower line", async () => {
    await sell("2026-12-10", [90_000]);
    await sell("2026-12-10", [85_000, 86_000]);
    expect((await last())[0]!.rate).toBe(86_000);
  });

  it("a cancelled bill does not count: back to the one before, then to nothing", async () => {
    const first = await sell("2026-12-01", [70_000]);
    const second = await sell("2026-12-10", [90_000]);
    await cancelSale(f.businessId, f.userId, second.id, { reason: "test" });
    expect((await last())[0]!.rate).toBe(70_000);
    await cancelSale(f.businessId, f.userId, first.id, { reason: "test" });
    expect(await last()).toEqual([]);
  });

  it("never another customer, a purchase, or another firm", async () => {
    await sell("2026-12-10", [90_000]);
    await createPurchase(f.businessId, f.userId, createPurchaseSchema.parse({ date: "2026-12-11", supplierContactId: f.bothId, supplierInvoiceNo: "S-1", lines: [{ kind: "item", itemId: f.itemId, qtyMilli: 1000, rate: 40_000 }] }));
    expect(await last(f.bothId)).toEqual([]);
    expect(await last(f.customerId, (await makeFirm()).businessId)).toEqual([]);
  });

  it("several items at once; the never-bought one is left out", async () => {
    const [other] = await db.insert(items).values({ businessId: f.businessId, description: "SHIRT", hsnCode: "62114290", unit: "PCS" }).returning();
    await sell("2026-12-10", [90_000]);
    expect((await lastRates(f.businessId, f.customerId, [f.itemId, other!.id])).map((r) => r.itemId)).toEqual([f.itemId]);
  });

  it("the same form sent 5 times at once is one bill, and stock moves once", async () => {
    const saveKey = randomUUID();
    const bills = await Promise.all(Array.from({ length: 5 }, () => sell("2026-12-10", [90_000], { saveKey })));
    expect(new Set(bills.map((b) => b.id)).size).toBe(1);
    expect(await billCount()).toBe(1);
    expect((await getItem(f.businessId, f.itemId)).stockQty).toBe(99);
    // Sent again later (the reply was lost): still the same bill.
    expect((await sell("2026-12-10", [90_000], { saveKey })).id).toBe(bills[0]!.id);
  });

  it("the last pieces sold twice at once by the same form: no false 'out of stock'", async () => {
    const saveKey = randomUUID();
    const more = { saveKey, lines: [{ itemId: f.itemId, qty: 100, rate: 1_000 }] };
    const bills = await Promise.all([sell("2026-12-10", [], more), sell("2026-12-10", [], more)]);
    expect(bills[0]!.id).toBe(bills[1]!.id);
  });

  it("the form was changed after its bill was saved: refused, naming the saved bill", async () => {
    const saveKey = randomUUID();
    await sell("2026-12-10", [90_000], { saveKey });
    expect(await codeOf(sell("2026-12-10", [95_000], { saveKey }))).toBe("BILL_ALREADY_SAVED");
    expect(await billCount()).toBe(1);
  });

  it("two forms with the same details are two bills", async () => {
    await sell("2026-12-10", [90_000], { saveKey: randomUUID() });
    await sell("2026-12-10", [90_000], { saveKey: randomUUID() });
    expect(await billCount()).toBe(2);
  });
});
