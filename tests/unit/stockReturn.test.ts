import { describe, expect, it } from "vitest";
import { undoMovements } from "../../src/core/stockReturn.js";

const stock = (n: number) => new Map([["a", n]]);

describe("undoMovements", () => {
  it("a bill that moved nothing changes nothing", () => {
    expect(undoMovements([], new Map())).toEqual({ changes: [], shortfalls: [] });
  });
  it("sale: every piece comes back", () => {
    const r = undoMovements([{ itemId: "a", qtyChange: -5 }, { itemId: "a", qtyChange: -2 }], stock(0));
    expect(r).toEqual({ changes: [{ itemId: "a", qtyChange: 5 }, { itemId: "a", qtyChange: 2 }], shortfalls: [] });
  });
  it("purchase: added 100, 40 left -> takes 40, short 60", () => {
    const r = undoMovements([{ itemId: "a", qtyChange: 100 }], stock(40));
    expect(r).toEqual({ changes: [{ itemId: "a", qtyChange: -40 }], shortfalls: [{ itemId: "a", wanted: 100, taken: 40, short: 60 }] });
  });
  it("same item on two lines: the lines share what is left, and a 0 change is not written", () => {
    const r = undoMovements([{ itemId: "a", qtyChange: 30 }, { itemId: "a", qtyChange: 20 }], stock(30));
    expect(r.changes).toEqual([{ itemId: "a", qtyChange: -30 }]);
    expect(r.shortfalls).toEqual([{ itemId: "a", wanted: 50, taken: 30, short: 20 }]);
  });
  it("exactly enough: no shortfall", () => {
    expect(undoMovements([{ itemId: "a", qtyChange: 10 }], stock(10)).shortfalls).toEqual([]);
  });
});
