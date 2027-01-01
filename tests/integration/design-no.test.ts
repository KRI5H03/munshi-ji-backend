// Design number is optional. Opt-in, see payments.test.ts for how to run.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../src/db/connection.js";
import { createItem, listItems, updateItem } from "../../src/services/item.service.js";
import { createSale, getSale } from "../../src/services/sale.service.js";
import { createSaleSchema } from "../../src/validators/invoice.validator.js";
import { createItemSchema, updateItemSchema } from "../../src/validators/item.validator.js";
import { makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("optional design no. (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  const add = (description: string, designNo?: string | null) =>
    createItem(f.businessId, f.userId, createItemSchema.parse({ description, hsnCode: "62114290", unit: "PCS", openingStock: 10, ...(designNo === undefined ? {} : { designNo }) }));
  const clash = (p: Promise<unknown>) => p.then(() => "OK", (e: { cause?: { constraint_name?: string } }) => e.cause?.constraint_name);
  beforeAll(async () => {
    f = await makeFirm(10);
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("many items can be blank: left out, empty and spaces all save as null", async () => {
    expect([(await add("SHIRT")).designNo, (await add("PANT", "")).designNo, (await add("COAT", "  ")).designNo]).toEqual([null, null, null]);
  });
  it("a used design no. stays unique, any capitals", async () => {
    await add("SUIT", "BC-1");
    expect(await clash(add("SUIT 2", "bc-1"))).toBe("items_design_uq");
  });
  it("editing: null clears it, leaving it out keeps it", async () => {
    const i = await add("SAREE", "BC-2");
    expect((await updateItem(f.businessId, i.id, updateItemSchema.parse({ unit: "MTR" }))).designNo).toBe("BC-2");
    expect((await updateItem(f.businessId, i.id, updateItemSchema.parse({ designNo: "" }))).designNo).toBeNull();
    await add("SAREE 2", "BC-2"); // free again
  });
  it("search still finds an item without one", async () => {
    const r = await listItems(f.businessId, "coat", { page: 1, pageSize: 10, offset: 0 });
    expect(r.rows.map((x) => x.description)).toEqual(["COAT"]);
  });

  it("bill check: 5 lines of the SAME item, 10% then 4.762%, GST 5% -> 1,02,514.18 and 1,07,640.00", async () => {
    const lines = ([[16, 1760], [12, 1920], [12, 1970], [12, 1760], [12, 1970]] as const).map(([qty, rupees]) => ({ itemId: f.itemId, qty, rate: rupees * 100 }));
    const { updateBusiness } = await import("../../src/services/business.service.js");
    await updateBusiness(f.businessId, { trackStock: false });
    const bill = await createSale(f.businessId, f.userId, createSaleSchema.parse({ date: "2026-11-05", billedToContactId: f.customerId, lines, discounts: [10_000, 4_762] }));
    expect(bill).toMatchObject({ gross: 11_960_000, taxable: 10_251_418, igst: 0, grandTotal: 10_764_000 });
    expect(bill.cgst).toBe(bill.sgst);
    const doc = await getSale(f.businessId, bill.id);
    expect(doc.lines.map((l) => [l.lineNo, l.qty, l.designNo])).toEqual([[1, 16, null], [2, 12, null], [3, 12, null], [4, 12, null], [5, 12, null]]);
    expect(doc.lines.reduce((s, l) => s + l.taxable, 0)).toBe(10_251_418);
  });
});
