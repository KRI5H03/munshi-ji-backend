// What the Bills and Purchases lists send per row: whose bill it is, and if a purchase is paid.
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/list-rows.test.ts
import { afterAll, describe, expect, it } from "vitest";
import { db } from "../../src/db/connection.js";
import { parseListQuery } from "../../src/core/paging.js";
import { cancelPayment, markPurchasePaid } from "../../src/services/payment.service.js";
import { cancelPurchase, createPurchase, listPurchases } from "../../src/services/purchase.service.js";
import { createSale, listSales } from "../../src/services/sale.service.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("list rows (Postgres)", () => {
  afterAll(async () => {
    await db.$client.end();
  });

  it("purchases: unpaid, paid, unpaid again after its payment is cancelled, then cancelled; one row each", async () => {
    const f = await makeFirm(10);
    const buy = (no: string, paid?: { mode: "cash" }) =>
      createPurchase(
        f.businessId,
        f.userId,
        createPurchaseSchema.parse({ date: "2026-12-01", supplierContactId: f.supplierId, supplierInvoiceNo: no, lines: [{ kind: "item", itemId: f.itemId, qtyMilli: 1_000, rate: 50_000 }], paid }),
      );
    const states = async () => {
      const p = await listPurchases(f.businessId, parseListQuery({ sort: "oldest" }));
      expect(p.rows.every((r) => r.billedToContactId === f.supplierId)).toBe(true);
      expect(p.rows).toHaveLength(p.total);
      return Object.fromEntries(p.rows.map((r) => [r.supplierInvoiceNo, r.state]));
    };
    const a = await buy("A");
    await buy("B", { mode: "cash" });
    expect(await states()).toEqual({ A: "unpaid", B: "paid" });
    const pay = () => markPurchasePaid(f.businessId, f.userId, a.id, { date: "2026-12-02", mode: "cash" });
    const first = await pay();
    expect(await states()).toEqual({ A: "paid", B: "paid" });
    await cancelPayment(f.businessId, f.userId, first.id, { reason: "test" });
    expect(await states()).toEqual({ A: "unpaid", B: "paid" });
    // Paid again after a cancelled payment: still one row, not two.
    const second = await pay();
    expect(await states()).toEqual({ A: "paid", B: "paid" });
    await cancelPayment(f.businessId, f.userId, second.id, { reason: "test" });
    await cancelPurchase(f.businessId, f.userId, a.id, { reason: "test" });
    expect(await states()).toEqual({ A: "cancelled", B: "paid" });
  });

  it("sale bills carry the customer's id", async () => {
    const f = await makeFirm(10);
    await createSale(f.businessId, f.userId, createSaleSchema.parse({ date: "2026-12-01", billedToContactId: f.customerId, lines: [{ itemId: f.itemId, qty: 1, rate: 100_000 }] }));
    expect((await listSales(f.businessId, parseListQuery({}))).rows[0]!.billedToContactId).toBe(f.customerId);
  });
});
