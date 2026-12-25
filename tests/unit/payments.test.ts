import { describe, expect, it } from "vitest";
import {
  allocateFifo,
  daysBetween,
  isOverdue,
  previewReceipt,
  purchaseState,
  todayInIndia,
  type Credit,
  type DueBill,
} from "../../src/core/payments.js";

const bill = (id: string, date: string, total: number, seq = 0, cancelled = false): DueBill => ({ id, date, seq, total, cancelled });
const pay = (amount: number, kasar = 0, cancelled = false): Credit => ({ amount, kasar, cancelled });

// ₹10,000 (1 Apr), ₹5,000 (10 Apr), ₹2,000 (20 Apr)
const bills = [bill("c", "2026-04-20", 2_00_000), bill("a", "2026-04-01", 10_00_000), bill("b", "2026-04-10", 5_00_000)];

describe("allocateFifo", () => {
  it("no receipts: everything unpaid, oldest unpaid is the first bill", () => {
    const d = allocateFifo(bills, []);
    expect(d.bills.map((b) => [b.id, b.state])).toEqual([["a", "unpaid"], ["b", "unpaid"], ["c", "unpaid"]]);
    expect(d.owed).toBe(17_00_000);
    expect(d.oldestUnpaidDate).toBe("2026-04-01");
  });

  it("part-pay: ₹12,000 clears bill a, half of b; b keeps ₹3,000 unpaid", () => {
    const d = allocateFifo(bills, [pay(12_00_000)]);
    expect(d.bills).toEqual([
      { id: "a", total: 10_00_000, paid: 10_00_000, due: 0, state: "paid" },
      { id: "b", total: 5_00_000, paid: 2_00_000, due: 3_00_000, state: "part_paid" },
      { id: "c", total: 2_00_000, paid: 0, due: 2_00_000, state: "unpaid" },
    ]);
    expect(d.owed).toBe(5_00_000);
    expect(d.surplus).toBe(0);
    expect(d.oldestUnpaidDate).toBe("2026-04-10");
  });

  it("exact: ₹17,000 clears all three, nothing owed, no surplus", () => {
    const d = allocateFifo(bills, [pay(7_00_000), pay(10_00_000)]);
    expect(d.bills.every((b) => b.state === "paid")).toBe(true);
    expect([d.owed, d.surplus, d.oldestUnpaidDate]).toEqual([0, 0, null]);
  });

  it("surplus: ₹20,000 clears all and leaves ₹3,000 advance, used by the next bill", () => {
    const d = allocateFifo(bills, [pay(20_00_000)]);
    expect([d.owed, d.surplus]).toEqual([0, 3_00_000]);
    const next = allocateFifo([...bills, bill("d", "2026-05-01", 4_00_000)], [pay(20_00_000)]);
    expect(next.bills.at(-1)).toMatchObject({ id: "d", paid: 3_00_000, due: 1_00_000, state: "part_paid" });
    expect([next.owed, next.surplus]).toEqual([1_00_000, 0]);
  });

  it("kasar clears like money: ₹9,500 + ₹500 kasar clears the ₹10,000 bill", () => {
    const d = allocateFifo(bills, [pay(9_50_000, 50_000)]);
    expect(d.bills[0]).toMatchObject({ id: "a", state: "paid" });
    expect(d.credited).toBe(10_00_000);
    expect(d.owed).toBe(7_00_000);
  });

  it("cancelled receipt drops out: bills go back to unpaid", () => {
    const d = allocateFifo(bills, [pay(10_00_000, 0, true), pay(1_00_000)]);
    expect(d.bills[0]).toMatchObject({ id: "a", paid: 1_00_000, state: "part_paid" });
    expect(d.credited).toBe(1_00_000);
  });

  it("cancelled bill drops out: its money flows to the next bill", () => {
    const d = allocateFifo([bill("a", "2026-04-01", 10_00_000, 0, true), bill("b", "2026-04-10", 5_00_000)], [pay(6_00_000)]);
    expect(d.bills).toEqual([
      { id: "a", total: 10_00_000, paid: 0, due: 0, state: "cancelled" },
      { id: "b", total: 5_00_000, paid: 5_00_000, due: 0, state: "paid" },
    ]);
    expect([d.billed, d.owed, d.surplus]).toEqual([5_00_000, 0, 1_00_000]);
  });

  it("same date: lower seq is older", () => {
    const d = allocateFifo([bill("y", "2026-04-01", 100, 2), bill("x", "2026-04-01", 100, 1)], [pay(100)]);
    expect(d.bills.map((b) => [b.id, b.state])).toEqual([["x", "paid"], ["y", "unpaid"]]);
  });

  it("receipt before any bill: all surplus", () => {
    expect(allocateFifo([], [pay(5_000)])).toMatchObject({ owed: 0, surplus: 5_000, oldestUnpaidDate: null });
  });

  it("a ₹0 bill counts as paid", () => {
    expect(allocateFifo([bill("z", "2026-04-01", 0)], []).bills[0].state).toBe("paid");
  });

  it("refuses non-integer or negative paise", () => {
    expect(() => allocateFifo(bills, [pay(10.5)])).toThrow();
    expect(() => allocateFifo([bill("a", "2026-04-01", -1)], [])).toThrow();
  });
});

describe("previewReceipt", () => {
  it("₹12,000 after ₹3,000 already paid: shows what each bill gets now", () => {
    const p = previewReceipt(bills, [pay(3_00_000)], 12_00_000, 0);
    expect(p.cleared).toEqual([
      { id: "a", before: 7_00_000, after: 0, paidNow: 7_00_000 },
      { id: "b", before: 5_00_000, after: 0, paidNow: 5_00_000 },
    ]);
    expect(p.toSurplus).toBe(0);
    expect(p.dues.owed).toBe(2_00_000);
  });

  it("more than owed: the extra is shown as surplus", () => {
    const p = previewReceipt(bills, [], 18_00_000, 50_000);
    expect(p.cleared).toHaveLength(3);
    expect(p.toSurplus).toBe(1_50_000);
  });
});

describe("helpers", () => {
  it("purchaseState", () => {
    expect(purchaseState(false, 100, true)).toBe("paid");
    expect(purchaseState(false, 100, false)).toBe("unpaid");
    expect(purchaseState(true, 100, true)).toBe("cancelled");
    expect(purchaseState(false, 0, false)).toBe("paid");
  });

  it("overdue only after more than 60 days", () => {
    expect(daysBetween("2026-01-01", "2026-03-02")).toBe(60);
    expect(isOverdue("2026-01-01", "2026-03-02")).toBe(false);
    expect(isOverdue("2026-01-01", "2026-03-03")).toBe(true);
    expect(isOverdue(null, "2026-03-03")).toBe(false);
  });

  it("today in India rolls over at IST midnight, not UTC", () => {
    expect(todayInIndia(new Date("2026-12-19T18:29:00Z"))).toBe("2026-12-19");
    expect(todayInIndia(new Date("2026-12-19T18:31:00Z"))).toBe("2026-12-20");
  });
});

describe("opening balance (₹4,000 as on 5 Apr)", () => {
  const open = { amount: 4_00_000, asOn: "2026-04-05" };
  it("part-paid: the money goes to it first, even before an older bill", () => {
    const d = allocateFifo(bills, [pay(3_00_000)], open);
    expect(d.opening).toEqual({ ...open, paid: 3_00_000, due: 1_00_000, state: "part_paid" });
    expect(d.bills.every((b) => b.state === "unpaid")).toBe(true);
    expect([d.owed, d.oldestUnpaidDate]).toEqual([18_00_000, "2026-04-05"]);
  });
  it("fully paid: exact amount, the next unpaid is the first bill", () => {
    const d = allocateFifo(bills, [pay(4_00_000)], open);
    expect(d.opening).toMatchObject({ due: 0, state: "paid" });
    expect([d.owed, d.oldestUnpaidDate]).toEqual([17_00_000, "2026-04-01"]);
  });
  it("overpaid: the rest clears bills, then becomes an advance", () => {
    expect(allocateFifo(bills, [pay(14_00_000)], open).bills[0]).toMatchObject({ id: "a", state: "paid" });
    const d = allocateFifo(bills, [pay(22_00_000)], open);
    expect([d.owed, d.surplus, d.oldestUnpaidDate]).toEqual([0, 1_00_000, null]);
  });
  it("kasar clears it like money; a cancelled receipt gives it back", () => {
    expect(allocateFifo([], [pay(3_90_000, 10_000)], open).opening?.state).toBe("paid");
    expect(allocateFifo([], [pay(4_00_000, 0, true)], open)).toMatchObject({ owed: 4_00_000, oldestUnpaidDate: "2026-04-05" });
  });
});
