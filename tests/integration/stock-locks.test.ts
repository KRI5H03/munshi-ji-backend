// Runs against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration
// Many bills on the SAME items, with the lines in different orders, saved or cancelled at
// the same moment. Before items were locked in id order these deadlocked (500 INTERNAL).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import { businesses, contacts, items, users } from "../../src/db/schema/index.js";
import { cancelSale, createSale } from "../../src/services/sale.service.js";
import { cancelPurchase, createPurchase } from "../../src/services/purchase.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";

const run = process.env.INTEGRATION === "1";
const N = 20; // bills at the same moment
const ROUNDS = 10; // the deadlock window is small, so try it many times
const ITEMS = 8;

describe.skipIf(!run)("stock locks under load (Postgres)", () => {
  let businessId = "";
  let userId = "";
  let customerId = "";
  let supplierId = "";
  let itemIds: string[] = [];
  const START = 10_000;

  const stock = async () => {
    const rows = await db.select({ id: items.id, q: items.stockQty }).from(items).where(inArray(items.id, itemIds));
    return Object.fromEntries(rows.map((r) => [r.id, r.q]));
  };
  // Bill k uses all the items, in a shuffled order (so two bills usually disagree on the order).
  const order = (k: number) => {
    const r = [...itemIds];
    let x = k * 7919 + 17;
    for (let i = r.length - 1; i > 0; i--) {
      x = (x * 1103515245 + 12345) % 2147483648;
      const j = x % (i + 1);
      [r[i], r[j]] = [r[j]!, r[i]!];
    }
    return r;
  };
  const reasons = (results: PromiseSettledResult<unknown>[]) =>
    results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason).slice(0, 120));

  beforeAll(async () => {
    const tag = randomUUID().replace(/-/g, "").slice(0, 13).toUpperCase();
    const [u] = await db.insert(users).values({ name: "Lock", email: `${tag}@lock.local`, passwordHash: "x" }).returning();
    const [b] = await db.insert(businesses).values({ name: "LOCK FIRM", gstin: `09${tag}`, stateCode: "09", address: "Agra" }).returning();
    userId = u!.id;
    businessId = b!.id;
    const [c, s] = await db
      .insert(contacts)
      .values([
        { businessId, name: "LOCK CUST", contactType: "customer", city: "Agra", stateCode: "09" },
        { businessId, name: "LOCK SUP", contactType: "supplier", city: "Agra", stateCode: "09", gstin: `09${tag}` },
      ])
      .returning();
    customerId = c!.id;
    supplierId = s!.id;
    const rows = await db
      .insert(items)
      .values(Array.from({ length: ITEMS }, (_, i) => ({ businessId, description: `LOCK ${i}`, hsnCode: "62114290", designNo: `LK-${i}`, unit: "PCS", stockQty: START })))
      .returning();
    itemIds = rows.map((r) => r.id);
  });

  afterAll(async () => {
    await db.$client.end();
  });

  const saveSales = (round: number) =>
    Promise.allSettled(
      Array.from({ length: N }, (_, k) =>
        createSale(businessId, userId, createSaleSchema.parse({
          date: "2026-11-20",
          billedToContactId: customerId,
          lines: order(round * N + k).map((itemId) => ({ itemId, qty: 2, rate: 50_000 })),
        })),
      ),
    );

  it(`${ROUNDS} rounds of ${N} sale saves, then ${N} sale cancels, at once on ${ITEMS} shared items`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const saved = await saveSales(round);
      expect(reasons(saved), `round ${round}: saves`).toEqual([]);
      expect(Object.values(await stock())).toEqual(itemIds.map(() => START - 2 * N));
      const ids = saved.map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id);
      const cancelled = await Promise.allSettled(ids.map((id) => cancelSale(businessId, userId, id, { reason: "lock test" })));
      expect(reasons(cancelled), `round ${round}: cancels`).toEqual([]);
      expect(Object.values(await stock())).toEqual(itemIds.map(() => START));
    }
  }, 60_000);

  it(`${ROUNDS} rounds of ${N} purchase saves, then ${N} purchase cancels, at once on shared items`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const saved = await Promise.allSettled(
        Array.from({ length: N }, (_, k) =>
          createPurchase(businessId, userId, createPurchaseSchema.parse({
            date: "2026-11-20",
            supplierContactId: supplierId,
            supplierInvoiceNo: `LOCK-${round}-${k}`,
            lines: order(round * N + k + 999).map((itemId) => ({ kind: "item", itemId, qtyMilli: 3_000, rate: 40_000 })),
          })),
        ),
      );
      expect(reasons(saved), `round ${round}: saves`).toEqual([]);
      expect(Object.values(await stock())).toEqual(itemIds.map(() => START + 3 * N));
      const ids = saved.map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id);
      const cancelled = await Promise.allSettled(ids.map((id) => cancelPurchase(businessId, userId, id, { reason: "lock test" })));
      expect(reasons(cancelled), `round ${round}: cancels`).toEqual([]);
      expect(Object.values(await stock())).toEqual(itemIds.map(() => START));
    }
  }, 60_000);

  it(`${ROUNDS} mixed rounds: ${N} sale cancels + ${N} new sales + ${N} purchases, all at once`, async () => {
    let open = (await saveSales(100)).map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id);
    for (let round = 0; round < ROUNDS; round++) {
      const results = await Promise.allSettled([
        ...open.map((id) => cancelSale(businessId, userId, id, { reason: "lock test" })),
        ...Array.from({ length: N }, (_, k) =>
          createSale(businessId, userId, createSaleSchema.parse({
            date: "2026-11-21",
            billedToContactId: customerId,
            lines: order(5000 + round * N + k).map((itemId) => ({ itemId, qty: 2, rate: 50_000 })),
          })),
        ),
        ...Array.from({ length: N }, (_, k) =>
          createPurchase(businessId, userId, createPurchaseSchema.parse({
            date: "2026-11-21",
            supplierContactId: supplierId,
            supplierInvoiceNo: `MIX-${round}-${k}`,
            lines: order(9000 + round * N + k).map((itemId) => ({ kind: "item", itemId, qtyMilli: 2_000, rate: 40_000 })),
          })),
        ),
      ]);
      expect(reasons(results), `round ${round}`).toEqual([]);
      open = results.slice(N, 2 * N).map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id);
      // Start: 20 open sales (−40). Each round: 20 put back (+40), 20 new (−40), 20 purchases (+40).
      expect(Object.values(await stock())).toEqual(itemIds.map(() => START + 40 * round));
    }
  }, 60_000);
});
