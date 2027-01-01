import { describe, expect, it } from "vitest";
import { inUseMessage, type ContactUsage } from "../../src/services/contact-usage.service.js";

const u = (o: Partial<ContactUsage>): ContactUsage => ({ saleBills: 0, purchaseBills: 0, payments: 0, openings: 0, owesYou: 0, youOwe: 0, inUse: true, ...o });

describe("inUseMessage", () => {
  it("customer with dues: bills and what they owe", () => {
    expect(inUseMessage("VISHAL", u({ saleBills: 12, owesYou: 5_292_000 }))).toBe("VISHAL has 12 bills and owes ₹52,920 — can't delete.");
  });
  it("supplier: what you owe them, paise kept when not whole", () => {
    expect(inUseMessage("AGRA THREADS", u({ purchaseBills: 1, youOwe: 52_550 }))).toBe("AGRA THREADS has 1 bill and you owe them ₹525.50 — can't delete.");
  });
  it("all paid up: only the counts", () => {
    expect(inUseMessage("RAMU", u({ saleBills: 3, payments: 2 }))).toBe("RAMU has 3 bills and 2 payments — can't delete.");
  });
  it("only an opening balance", () => {
    expect(inUseMessage("RAMU", u({ openings: 1, owesYou: 100_000 }))).toBe("RAMU has an opening balance and owes ₹1,000 — can't delete.");
    expect(inUseMessage("RAMU", u({ saleBills: 1, payments: 1, openings: 1 }))).toBe("RAMU has 1 bill, 1 payment and an opening balance — can't delete.");
  });
  it("both sides owing", () => {
    expect(inUseMessage("RAMU", u({ saleBills: 2, purchaseBills: 1, owesYou: 100_000, youOwe: 50_000 }))).toBe(
      "RAMU has 3 bills, owes ₹1,000 and you owe them ₹500 — can't delete.",
    );
  });
});
