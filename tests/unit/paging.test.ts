import { describe, expect, it } from "vitest";
import { likePattern, parseOrder, parsePaging, parseSearch, slicePage } from "../../src/core/paging.js";

const code = (f: () => unknown) => {
  try {
    f();
    return "OK";
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe("parsePaging", () => {
  it("defaults to page 1 of 20", () => {
    expect(parsePaging({})).toEqual({ page: 1, pageSize: 20, offset: 0 });
  });
  it("page 3 of 50 starts at row 101 (offset 100)", () => {
    expect(parsePaging({ page: "3", pageSize: "50" })).toEqual({ page: 3, pageSize: 50, offset: 100 });
  });
  it("caps pageSize at 100", () => {
    expect(parsePaging({ pageSize: "5000" }).pageSize).toBe(100);
  });
  it("refuses page 0, negatives, words and decimals", () => {
    for (const q of [{ page: "0" }, { page: "-1" }, { page: "two" }, { pageSize: "1.5" }, { pageSize: "0" }, { page: ["1", "2"] }]) {
      expect(code(() => parsePaging(q))).toBe("INVALID_PAGING");
    }
  });
});

describe("slicePage", () => {
  const all = Array.from({ length: 120 }, (_, i) => i + 1);
  it("page 2 of 20 holds rows 21 to 40, total 120", () => {
    const p = slicePage(all, parsePaging({ page: "2" }));
    expect([p.rows[0], p.rows.at(-1), p.rows.length, p.total]).toEqual([21, 40, 20, 120]);
  });
  it("the last page holds the remaining 10", () => {
    expect(slicePage(all.slice(0, 110), parsePaging({ page: "6" })).rows).toHaveLength(10);
  });
  it("a page past the end is empty but keeps the total", () => {
    expect(slicePage(all, parsePaging({ page: "9" }))).toMatchObject({ rows: [], total: 120 });
  });
});

describe("parseOrder / parseSearch / likePattern", () => {
  it("newest by default, oldest on request, else 400", () => {
    expect(parseOrder(undefined)).toBe("newest");
    expect(parseOrder("oldest")).toBe("oldest");
    expect(code(() => parseOrder("price"))).toBe("INVALID_SORT");
  });
  it("trims search; blank is no search; over 100 is refused", () => {
    expect(parseSearch("  ram ")).toBe("ram");
    expect(parseSearch("   ")).toBeUndefined();
    expect(code(() => parseSearch("x".repeat(101)))).toBe("SEARCH_TOO_LONG");
  });
  it("escapes % and _ so they are matched as typed", () => {
    expect(likePattern("10%_a")).toBe("%10\\%\\_a%");
  });
});
