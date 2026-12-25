// "Track stock" switch. Opt-in, see payments.test.ts for how to run.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import { auditLogs, items, stockMovements } from "../../src/db/schema/index.js";
import { updateBusiness } from "../../src/services/business.service.js";
import { adjustStock } from "../../src/services/item.service.js";
import { cancelPurchase, createPurchase } from "../../src/services/purchase.service.js";
import { cancelSale, createSale, getSale } from "../../src/services/sale.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { codeOf, makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("track stock (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  let n = 0;
  const track = (trackStock: boolean) => updateBusiness(f.businessId, { trackStock });
  const stock = async () => (await db.select().from(items).where(eq(items.id, f.itemId)))[0]!.stockQty;
  const setStock = (stockQty: number) => db.update(items).set({ stockQty }).where(eq(items.id, f.itemId));
  const moves = (id: string) => db.select().from(stockMovements).where(eq(stockMovements.invoiceId, id));
  const sell = (qty: number) =>
    createSale(f.businessId, f.userId, createSaleSchema.parse({ date: "2026-11-05", billedToContactId: f.customerId, lines: [{ itemId: f.itemId, qty, rate: 100_000 }] }));
  const buy = (qty: number) =>
    createPurchase(
      f.businessId,
      f.userId,
      createPurchaseSchema.parse({ date: "2026-11-05", supplierContactId: f.supplierId, supplierInvoiceNo: `S-${++n}`, lines: [{ kind: "item", itemId: f.itemId, qtyMilli: qty * 1000, rate: 50_000 }] }),
    );
  const undoSale = (id: string) => cancelSale(f.businessId, f.userId, id, { reason: "test" });
  const undoBuy = (id: string) => cancelPurchase(f.businessId, f.userId, id, { reason: "test" });
  const cancelLog = async (id: string) =>
    (await db.select().from(auditLogs).where(and(eq(auditLogs.recordId, id), eq(auditLogs.action, "cancel"))))[0]!.newData as Record<string, unknown>;

  beforeAll(async () => {
    f = await makeFirm(0);
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("is ON for a new firm: selling with 0 stock is refused", async () => {
    expect(await codeOf(sell(1))).toBe("INSUFFICIENT_STOCK");
  });

  it("OFF: sells with 0 stock, writes no movement, and cancelling adds nothing", async () => {
    await track(false);
    const bill = await sell(5);
    expect(await stock()).toBe(0);
    expect(await moves(bill.id)).toHaveLength(0);
    expect((await getSale(f.businessId, bill.id)).stockMoved).toBe(false);
    await undoSale(bill.id);
    expect(await stock()).toBe(0);
    expect(await moves(bill.id)).toHaveLength(0);
  });

  it("OFF: a purchase does not change stock, nor does cancelling it", async () => {
    const p = await buy(7);
    expect(await stock()).toBe(0);
    await undoBuy(p.id);
    expect(await stock()).toBe(0);
  });

  it("saved OFF, cancelled ON: still nothing to reverse", async () => {
    const bill = await sell(5);
    await track(true);
    await setStock(3);
    await undoSale(bill.id);
    expect(await stock()).toBe(3);
  });

  it("saved ON, cancelled OFF: the sale's pieces come back", async () => {
    const bill = await sell(2); // 3 -> 1
    expect((await getSale(f.businessId, bill.id)).stockMoved).toBe(true);
    await track(false);
    await undoSale(bill.id);
    expect(await stock()).toBe(3);
  });

  it("purchase saved ON with some sold: ON refuses, OFF stops at 0 and logs the shortfall", async () => {
    await track(true);
    await setStock(0);
    const p = await buy(100);
    await setStock(40);
    expect(await codeOf(undoBuy(p.id))).toBe("INSUFFICIENT_STOCK");
    expect(await stock()).toBe(40);
    await track(false);
    await undoBuy(p.id);
    expect(await stock()).toBe(0);
    expect(await cancelLog(p.id)).toMatchObject({ status: "cancelled", stockShortfall: [{ itemId: f.itemId, wanted: 100, taken: 40, short: 60 }] });
  });

  it("OFF: adjusting stock by hand is refused", async () => {
    expect(await codeOf(adjustStock(f.businessId, f.userId, f.itemId, { change: 5, note: "x" }))).toBe("STOCK_OFF");
  });
});
