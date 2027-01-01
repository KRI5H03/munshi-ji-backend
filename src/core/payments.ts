// Who owes what, worked out live. Nothing here is stored.
//
// Customers: every active receipt (amount + kasar) goes into one pot. The pot
// clears the OLDEST active sale bill first, then the next (FIFO). A part-paid
// bill keeps its remainder unpaid; money left after the last bill is surplus
// (an advance that the next bill uses up). Cancelled bills and cancelled
// receipts simply drop out, so everything re-flows by itself.
//
// Opening balance: what was owed before the "as on" day. The pot clears it FIRST,
// before any bill, and until it is clear its date is the oldest unpaid date.
//
// Suppliers: each purchase is paid in full by its own payment, so a purchase
// is "paid" when it has an active payment, else "unpaid". Their opening balance is
// cleared in parts, by payments that have no purchase.

export type BillState = "paid" | "part_paid" | "unpaid" | "cancelled";

export type DueBill = {
  id: string;
  date: string; // YYYY-MM-DD
  seq: number; // tie-break on the same date (bill serial / creation order)
  total: number; // paise
  cancelled: boolean;
};

export type Credit = {
  amount: number; // paise
  kasar: number; // paise written off; clears bills like money
  cancelled: boolean;
};

export type BillAllocation = {
  id: string;
  total: number;
  paid: number;
  due: number;
  state: BillState;
};

export type Opening = { amount: number; asOn: string };
export type OpeningState = Opening & { paid: number; due: number; state: BillState };

export function openingState(o: Opening, paid: number): OpeningState {
  const due = o.amount - paid;
  return { amount: o.amount, asOn: o.asOn, paid, due, state: due === 0 ? "paid" : paid > 0 ? "part_paid" : "unpaid" };
}

export type Dues = {
  opening: OpeningState | null;
  bills: BillAllocation[]; // oldest first
  billed: number; // active bills
  credited: number; // active receipts, amount + kasar
  owed: number; // >= 0
  surplus: number; // >= 0; never both owed and surplus
  oldestUnpaidDate: string | null;
};

function assertPaise(name: string, n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`payments: ${name} must be whole paise >= 0, got ${n}.`);
  }
}

/** Oldest first: by date, then by seq. */
export function byOldest<T extends { date: string; seq: number }>(a: T, b: T): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq;
}

/** FIFO: clears the opening balance, then the oldest active bill first, with all active credits. */
export function allocateFifo(bills: DueBill[], credits: Credit[], open: Opening | null = null): Dues {
  let pot = 0;
  for (const c of credits) {
    assertPaise("amount", c.amount);
    assertPaise("kasar", c.kasar);
    if (!c.cancelled) pot += c.amount + c.kasar;
  }
  const credited = pot;
  let billed = 0;
  let oldestUnpaidDate: string | null = null;
  let opening: OpeningState | null = null;
  if (open) {
    assertPaise("opening balance", open.amount);
    opening = openingState(open, Math.min(pot, open.amount));
    pot -= opening.paid;
    if (opening.due > 0) oldestUnpaidDate = open.asOn;
  }
  const out: BillAllocation[] = [];
  for (const b of [...bills].sort(byOldest)) {
    assertPaise("bill total", b.total);
    if (b.cancelled) {
      out.push({ id: b.id, total: b.total, paid: 0, due: 0, state: "cancelled" });
      continue;
    }
    billed += b.total;
    const paid = Math.min(pot, b.total);
    pot -= paid;
    const due = b.total - paid;
    const state: BillState = due === 0 ? "paid" : paid > 0 ? "part_paid" : "unpaid";
    if (due > 0 && oldestUnpaidDate === null) oldestUnpaidDate = b.date;
    out.push({ id: b.id, total: b.total, paid, due, state });
  }
  const charged = billed + (opening?.amount ?? 0);
  return {
    opening,
    bills: out,
    billed,
    credited,
    owed: Math.max(0, charged - credited),
    surplus: Math.max(0, credited - charged),
    oldestUnpaidDate,
  };
}

export type ReceiptPreview = {
  dues: Dues; // after the new receipt
  cleared: { id: string; before: number; after: number; paidNow: number }[];
  toSurplus: number; // part of this receipt left over as advance
};

/** What a new receipt would do, before saving it. */
export function previewReceipt(
  bills: DueBill[],
  credits: Credit[],
  amount: number,
  kasar: number,
  open: Opening | null = null,
): ReceiptPreview {
  const before = allocateFifo(bills, credits, open);
  const dues = allocateFifo(bills, [...credits, { amount, kasar, cancelled: false }], open);
  const was = new Map(before.bills.map((b) => [b.id, b.due]));
  const cleared = dues.bills
    .map((b) => ({ id: b.id, before: was.get(b.id) ?? 0, after: b.due }))
    .filter((b) => b.after < b.before)
    .map((b) => ({ ...b, paidNow: b.before - b.after }));
  return { dues, cleared, toSurplus: dues.surplus - before.surplus };
}

/** Suppliers: a purchase is paid when it has an active payment. */
export function purchaseState(cancelled: boolean, total: number, hasActivePayment: boolean): BillState {
  if (cancelled) return "cancelled";
  return hasActivePayment || total === 0 ? "paid" : "unpaid";
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);
}

export const OVERDUE_DAYS = 60;

/** Customers only: red when the oldest unpaid bill is more than 60 days old. */
export function isOverdue(oldestUnpaidDate: string | null, today: string): boolean {
  return oldestUnpaidDate !== null && daysBetween(oldestUnpaidDate, today) > OVERDUE_DAYS;
}

/** First and last day of the month a date is in: "2026-12-15" -> 2026-12-01 to 2026-12-31. */
export function monthRange(date: string): { from: string; to: string } {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); // day 0 of the next month
  return { from: `${date.slice(0, 7)}-01`, to: `${date.slice(0, 7)}-${String(last).padStart(2, "0")}` };
}

/** Today in India (YYYY-MM-DD), for "no future dates". */
export function todayInIndia(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
