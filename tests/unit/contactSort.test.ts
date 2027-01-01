import { describe, expect, it } from "vitest";
import { parseContactSort } from "../../src/core/paging.js";
import { monthRange } from "../../src/core/payments.js";

describe("parseContactSort", () => {
  it("name by default; the four sorts; anything else is a 400", () => {
    expect([undefined, "", "name", "bills", "owes_us", "we_owe"].map(parseContactSort)).toEqual(["name", "name", "name", "bills", "owes_us", "we_owe"]);
    expect(() => parseContactSort("newest")).toThrow("sort must be");
  });
});

describe("monthRange", () => {
  it("first to last day, also for February and December", () => {
    expect(monthRange("2026-12-15")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(monthRange("2027-02-28")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(monthRange("2028-02-01")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});
