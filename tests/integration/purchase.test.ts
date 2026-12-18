// Runs against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import {
  businesses,
  contacts,
  items,
  ledgerEntries,
  stockMovements,
  users,
} from "../../src/db/schema/index.js";
import {
  cancelPurchase,
  createPurchase,
  getPurchase,
  listPurchases,
} from "../../src/services/purchase.service.js";
import { createSale, getSale } from "../../src/services/sale.service.js";
import { createPurchaseSchema } from "../../src/validators/invoice.validator.js";

const run = process.env.INTEGRATION === "1";

describe.skipIf(!run)("purchase bills (Postgres)", () => {
  let businessId = "";
  let userId = "";
  let supplierId = "";
  let customerId = "";
  let itemId = "";

  const stockOf = async () => {
    const [row] = await db
      .select({ q: items.stockQty })
      .from(items)
      .where(eq(items.id, itemId));
    return row?.q;
  };
  const body = (no: string, qty = 100) =>
    createPurchaseSchema.parse({
      date: "2026-11-16",
      supplierContactId: supplierId,
      supplierInvoiceNo: no,
      lines: [{ itemId, qty, rate: 85000 }],
      shippingCost: 50000,
      transportType: "Road",
    });

  beforeAll(async () => {
    const tag = randomUUID().replace(/-/g, "").slice(0, 13).toUpperCase();
    const [u] = await db
      .insert(users)
      .values({ name: "Test", email: `${tag}@test.local`, passwordHash: "x" })
      .returning();
    const [b] = await db
      .insert(businesses)
      .values({ name: "TEST FIRM", gstin: `09${tag}`, stateCode: "09", address: "Agra" })
      .returning();
    userId = u!.id;
    businessId = b!.id;
    const [s, c] = await db
      .insert(contacts)
      .values([
        { businessId, name: "SURAT FABRICS", contactType: "supplier", city: "Surat", stateCode: "24" },
        { businessId, name: "VISHAL GARMENTS", contactType: "customer", city: "Agra", stateCode: "09" },
      ])
      .returning();
    supplierId = s!.id;
    customerId = c!.id;
    const [i] = await db
      .insert(items)
      .values({ businessId, description: "KURTA", hsnCode: "62114290", designNo: "BC-101", unit: "PCS" })
      .returning();
    itemId = i!.id;
  });

  afterAll(async () => {
    await db.$client.end();
  });

  let firstId = "";

  it("creates a purchase: stock up, IGST, ledger credit, shipping stored only", async () => {
    const inv = await createPurchase(businessId, userId, body("sv-1"));
    firstId = inv.id;
    // 100 × ₹850 = ₹85,000; Surat(24) → Agra(09) = IGST 5% = ₹4,250
    expect(inv).toMatchObject({
      docType: "purchase",
      serial: null,
      invoiceNo: null,
      supplierInvoiceNo: "SV-1",
      billedToName: "SURAT FABRICS",
      placeOfSupply: "09",
      taxable: 8_500_000,
      igst: 425_000,
      cgst: 0,
      grandTotal: 8_925_000, // ₹89,250 — shipping ₹500 NOT added
      shippingCost: 50_000,
      transportType: "Road",
    });
    expect(await stockOf()).toBe(100);
    const ledger = await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.invoiceId, inv.id));
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ entryType: "purchase", credit: 8_925_000, debit: 0 });
    const moves = await db
      .select()
      .from(stockMovements)
      .where(eq(stockMovements.invoiceId, inv.id));
    expect(moves.map((m) => [m.reason, m.qtyChange])).toEqual([["purchase", 100]]);

    const doc = await getPurchase(businessId, inv.id);
    expect(doc.lines).toHaveLength(1);
    expect(doc.taxSummary[0]).toMatchObject({ taxable: 8_500_000, igst: 425_000 });
    const list = await listPurchases(businessId, "sv-1");
    expect(list.map((r) => r.id)).toEqual([inv.id]);
    expect((await listPurchases(businessId, "surat")).length).toBe(1);
  });

  it("rejects a customer as the party", async () => {
    await expect(
      createPurchase(businessId, userId, { ...body("SV-X"), supplierContactId: customerId }),
    ).rejects.toMatchObject({ status: 400, code: "NOT_A_SUPPLIER" });
  });

  it("rejects the same supplier bill number twice (any case)", async () => {
    await expect(createPurchase(businessId, userId, body("  Sv-1 "))).rejects.toMatchObject({
      status: 409,
      code: "DUPLICATE_SUPPLIER_BILL",
      message: "Bill SV-1 from SURAT FABRICS is already entered.",
    });
    expect(await stockOf()).toBe(100); // nothing changed
  });

  it("two saves of the same bill at once: one wins, one gets 409", async () => {
    const results = await Promise.allSettled([
      createPurchase(businessId, userId, body("SV-RACE", 1)),
      createPurchase(businessId, userId, body("SV-RACE", 1)),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect((bad[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: "DUPLICATE_SUPPLIER_BILL",
    });
    const { id } = (ok[0] as PromiseFulfilledResult<{ id: string }>).value;
    await cancelPurchase(businessId, userId, id, { reason: "test cleanup" });
    expect(await stockOf()).toBe(100);
  });

  it("refuses to cancel when the stock was already sold, and changes nothing", async () => {
    const sale = await createSale(businessId, userId, {
      date: "2026-11-17",
      billedToContactId: customerId,
      lines: [{ itemId, qty: 60, rate: 100000 }],
      discounts: [],
    });
    expect((await getSale(businessId, sale.id)).invoice.docType).toBe("sale");
    expect(await getPurchase(businessId, sale.id).catch((e) => e.code)).toBe(
      "INVOICE_NOT_FOUND",
    );
    expect(await stockOf()).toBe(40);

    await expect(
      cancelPurchase(businessId, userId, firstId, { reason: "Wrong bill" }),
    ).rejects.toMatchObject({ status: 409, code: "INSUFFICIENT_STOCK" });
    expect(await stockOf()).toBe(40);
    const doc = await getPurchase(businessId, firstId);
    expect(doc.invoice.status).toBe("active");
  });

  it("cancels: stock down, ledger debit, status cancelled", async () => {
    // Buy 60 more so 100 are on hand again, then cancel the first bill.
    await createPurchase(businessId, userId, body("SV-2", 60));
    expect(await stockOf()).toBe(100);

    const inv = await cancelPurchase(businessId, userId, firstId, { reason: "Wrong bill" });
    expect(inv).toMatchObject({ status: "cancelled", cancelReason: "Wrong bill" });
    expect(await stockOf()).toBe(0);
    const ledger = await db
      .select()
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.invoiceId, firstId), eq(ledgerEntries.entryType, "cancel")));
    expect(ledger[0]).toMatchObject({ debit: 8_925_000, credit: 0 });

    await expect(
      cancelPurchase(businessId, userId, firstId, { reason: "again" }),
    ).rejects.toMatchObject({ status: 409, code: "ALREADY_CANCELLED" });
  });

  it("re-enters the same bill number after it was cancelled", async () => {
    const again = await createPurchase(businessId, userId, body("SV-1"));
    expect(again.id).not.toBe(firstId);
    expect(again.status).toBe("active");
    expect(await stockOf()).toBe(100);
    // Still blocked while that new one is active.
    await expect(createPurchase(businessId, userId, body("SV-1"))).rejects.toMatchObject({
      code: "DUPLICATE_SUPPLIER_BILL",
    });
  });
});
