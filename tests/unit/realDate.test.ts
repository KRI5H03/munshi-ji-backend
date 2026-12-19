import { describe, expect, it } from "vitest";
import { isRealDate } from "../../src/core/fy.js";
import { dateField } from "../../src/validators/date.js";
import { createPurchaseSchema, createSaleSchema } from "../../src/validators/invoice.validator.js";
import { markPaidSchema, receivePaymentSchema } from "../../src/validators/payment.validator.js";

const ID = "11111111-1111-4111-8111-111111111111";
const BAD = ["2026-02-30", "2026-13-01", "2026-00-10", "2026-04-31", "2026-11-00", "2027-02-29"];
const GOOD = ["2026-02-28", "2028-02-29", "2026-12-31", "2026-04-30"];

describe("isRealDate", () => {
  it.each(BAD)("refuses %s", (d) => expect(isRealDate(d)).toBe(false));
  it.each(GOOD)("accepts %s", (d) => expect(isRealDate(d)).toBe(true));
  it("refuses the wrong shape", () => {
    expect(isRealDate("20-02-2026")).toBe(false);
    expect(isRealDate("2026-2-3")).toBe(false);
  });
});

describe("every date field uses the shared rule", () => {
  const sale = (date: string) => createSaleSchema.safeParse({ date, billedToContactId: ID, lines: [{ itemId: ID, qty: 1, rate: 100 }] });
  const purchase = (date: string) =>
    createPurchaseSchema.safeParse({ date, supplierContactId: ID, supplierInvoiceNo: "X-1", lines: [{ kind: "item", itemId: ID, qtyMilli: 1000, rate: 100 }] });
  const receipt = (date: string) => receivePaymentSchema.safeParse({ contactId: ID, date, amount: 100, mode: "cash" });
  const paid = (date: string) => markPaidSchema.safeParse({ date, mode: "cash" });

  for (const [name, parse] of [["sale", sale], ["purchase", purchase], ["receipt", receipt], ["mark paid", paid]] as const) {
    it(`${name}: 2026-02-30 and 2026-13-01 refused, 2026-02-28 accepted`, () => {
      expect(parse("2026-02-30").success).toBe(false);
      expect(parse("2026-13-01").success).toBe(false);
      expect(parse("2026-02-28").success).toBe(true);
    });
  }

  it("says what is wrong", () => {
    const r = dateField.safeParse("2026-02-30");
    expect(r.success ? "" : r.error.issues[0]!.message).toBe("Not a real date. Check the day and month.");
  });
});
