// Runs against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration
import { parsePaging } from "../../src/core/paging.js";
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
  let localSupplierId = "";
  let unregisteredId = "";
  let customerId = "";
  let itemId = "";
  let shirtId = "";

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
      lines: [{ kind: "item", itemId, qtyMilli: qty * 1000, rate: 85000 }],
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
    const rows = await db
      .insert(contacts)
      .values([
        { businessId, name: "SURAT FABRICS", contactType: "supplier", city: "Surat", stateCode: "24", gstin: `24${tag}` },
        { businessId, name: "VISHAL GARMENTS", contactType: "customer", city: "Agra", stateCode: "09" },
        { businessId, name: "AGRA THREADS", contactType: "supplier", city: "Agra", stateCode: "09", gstin: `09${tag}` },
        { businessId, name: "RAMU KIRANA", contactType: "both", city: "Agra", stateCode: "09" },
      ])
      .returning();
    const [s, c] = rows;
    supplierId = s!.id;
    customerId = c!.id;
    localSupplierId = rows[2]!.id;
    unregisteredId = rows[3]!.id;
    const [i] = await db
      .insert(items)
      .values({ businessId, description: "KURTA", hsnCode: "62114290", designNo: "BC-101", unit: "PCS" })
      .returning();
    itemId = i!.id;
    const [sh] = await db
      .insert(items)
      .values({ businessId, description: "SHIRT", hsnCode: "62052000", designNo: "SH-7", unit: "PCS" })
      .returning();
    shirtId = sh!.id;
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
    const q = (search: string) => ({ search, order: "newest" as const, paging: parsePaging({}) });
    const list = await listPurchases(businessId, q("sv-1"));
    expect(list.rows.map((r) => r.id)).toEqual([inv.id]);
    expect((await listPurchases(businessId, q("surat"))).total).toBe(1);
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
  // ── Item + raw-material lines ───────────────────────────
  const shirtStock = async () => {
    const [row] = await db
      .select({ q: items.stockQty })
      .from(items)
      .where(eq(items.id, shirtId));
    return row?.q;
  };
  const fabric = (over: Record<string, unknown> = {}) => ({
    kind: "free",
    description: "Cotton fabric",
    hsnCode: "5208",
    qtyMilli: 45_500, // 45.5
    unit: "mtr",
    rate: 12_050, // ₹120.50
    gstRateBp: 1200,
    ...over,
  });
  let mixedId = "";

  it("mixed bill: item line + raw material, CGST/SGST, stock only for the item", async () => {
    const inv = await createPurchase(
      businessId,
      userId,
      createPurchaseSchema.parse({
        date: "2026-11-18",
        supplierContactId: localSupplierId,
        supplierInvoiceNo: "AT-1",
        lines: [
          { kind: "item", itemId: shirtId, qtyMilli: 10_000, rate: 85_000 }, // 10 x ₹850, GST by rule
          fabric(),
        ],
      }),
    );
    mixedId = inv.id;
    // Item:   ₹8,500.00 @ 5%  -> CGST ₹212.50 + SGST ₹212.50
    // Fabric: 45.5 x ₹120.50 = ₹5,482.75 @ 12% -> 6% = ₹328.965 -> ₹328.97 each
    // Taxable ₹13,982.75 + tax ₹1,082.94 = ₹15,065.69 -> ₹15,066 (round-off +₹0.31)
    expect(inv).toMatchObject({
      gross: 1_398_275,
      taxable: 1_398_275,
      cgst: 54_147,
      sgst: 54_147,
      igst: 0,
      roundOff: 31,
      grandTotal: 1_506_600,
    });
    expect(await shirtStock()).toBe(10);
    const doc = await getPurchase(businessId, inv.id);
    expect(doc.lines).toMatchObject([
      { lineNo: 1, itemId: shirtId, description: "SHIRT", hsnCode: "62052000", designNo: "SH-7", unit: "PCS", qtyMilli: 10_000, gross: 850_000, gstRateBp: 500 },
      { lineNo: 2, itemId: null, description: "Cotton fabric", hsnCode: "5208", designNo: null, unit: "MTR", qtyMilli: 45_500, rate: 12_050, gross: 548_275, gstRateBp: 1200 },
    ]);
    expect(doc.taxSummary).toHaveLength(2);
    const moves = await db
      .select()
      .from(stockMovements)
      .where(eq(stockMovements.invoiceId, inv.id));
    expect(moves.map((m) => [m.itemId, m.qtyChange])).toEqual([[shirtId, 10]]);
    const [credit] = await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.invoiceId, inv.id));
    expect(credit).toMatchObject({ contactId: localSupplierId, credit: 1_506_600, debit: 0 });
  });

  it("item line: the GST % sent wins over the garment rule", async () => {
    const inv = await createPurchase(
      businessId,
      userId,
      createPurchaseSchema.parse({
        date: "2026-11-18",
        supplierContactId: localSupplierId,
        supplierInvoiceNo: "AT-2",
        lines: [{ kind: "item", itemId: shirtId, qtyMilli: 1_000, rate: 85_000, gstRateBp: 1200 }],
      }),
    );
    const doc = await getPurchase(businessId, inv.id);
    expect(doc.lines[0]?.gstRateBp).toBe(1200);
    expect(inv).toMatchObject({ cgst: 5_100, sgst: 5_100, grandTotal: 95_200 }); // ₹850 + 12%
    expect(await shirtStock()).toBe(11);
  });

  it("supplier with no GSTIN: every line forced to 0%", async () => {
    const inv = await createPurchase(
      businessId,
      userId,
      createPurchaseSchema.parse({
        date: "2026-11-18",
        supplierContactId: unregisteredId,
        supplierInvoiceNo: "RK-1",
        lines: [fabric({ gstRateBp: 1800 })],
      }),
    );
    // ₹5,482.75, no GST -> ₹5,483 (round-off +₹0.25)
    expect(inv).toMatchObject({ taxable: 548_275, cgst: 0, sgst: 0, igst: 0, roundOff: 25, grandTotal: 548_300 });
    const doc = await getPurchase(businessId, inv.id);
    expect(doc.lines[0]?.gstRateBp).toBe(0);
    expect(doc.taxSummary).toMatchObject([{ gstRateBp: 0, taxable: 548_275 }]);
  });

  it("cancel a raw-material-only bill: ledger debit, no stock change", async () => {
    const inv = await createPurchase(
      businessId,
      userId,
      createPurchaseSchema.parse({
        date: "2026-11-18",
        supplierContactId: localSupplierId,
        supplierInvoiceNo: "AT-3",
        lines: [fabric({ qtyMilli: 1_250, unit: "kg", rate: 40_000, gstRateBp: 500 })], // 1.25 KG x ₹400 = ₹500
      }),
    );
    expect(inv.grandTotal).toBe(52_500); // ₹500 + 5%
    const before = await shirtStock();
    const cancelled = await cancelPurchase(businessId, userId, inv.id, { reason: "Returned" });
    expect(cancelled.status).toBe("cancelled");
    expect(await shirtStock()).toBe(before);
    const moves = await db
      .select()
      .from(stockMovements)
      .where(eq(stockMovements.invoiceId, inv.id));
    expect(moves).toHaveLength(0);
    const [debit] = await db
      .select()
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.invoiceId, inv.id), eq(ledgerEntries.entryType, "cancel")));
    expect(debit).toMatchObject({ debit: 52_500, credit: 0 });
  });

  it("cancel a mixed bill: refused if its items were sold, else stock down by the item qty only", async () => {
    // 11 shirts on hand; sell 5 -> 6 left, but the mixed bill added 10.
    await createSale(businessId, userId, {
      date: "2026-11-19",
      billedToContactId: customerId,
      lines: [{ itemId: shirtId, qty: 5, rate: 100000 }],
      discounts: [],
    });
    await expect(
      cancelPurchase(businessId, userId, mixedId, { reason: "Wrong" }),
    ).rejects.toMatchObject({ status: 409, code: "INSUFFICIENT_STOCK" });
    expect(await shirtStock()).toBe(6);
    expect((await getPurchase(businessId, mixedId)).invoice.status).toBe("active");

    // Buy 4 more -> 10 on hand, now the cancel goes through.
    await createPurchase(
      businessId,
      userId,
      createPurchaseSchema.parse({
        date: "2026-11-19",
        supplierContactId: localSupplierId,
        supplierInvoiceNo: "AT-4",
        lines: [{ kind: "item", itemId: shirtId, qtyMilli: 4_000, rate: 85_000 }],
      }),
    );
    const inv = await cancelPurchase(businessId, userId, mixedId, { reason: "Wrong" });
    expect(inv.status).toBe("cancelled");
    expect(await shirtStock()).toBe(0);
  });

  it("a deleted item cannot go on a new purchase", async () => {
    const [gone] = await db
      .insert(items)
      .values({ businessId, description: "OLD", hsnCode: "62052000", designNo: "OLD-1", unit: "PCS", deletedAt: new Date() })
      .returning();
    await expect(
      createPurchase(
        businessId,
        userId,
        createPurchaseSchema.parse({
          date: "2026-11-19",
          supplierContactId: localSupplierId,
          supplierInvoiceNo: "AT-5",
          lines: [{ kind: "item", itemId: gone!.id, qtyMilli: 1_000, rate: 100 }],
        }),
      ),
    ).rejects.toMatchObject({ status: 400, code: "ITEM_NOT_FOUND" });
  });
});
