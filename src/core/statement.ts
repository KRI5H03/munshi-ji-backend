// The statement of one account for a date range, like the ledger page of accounting software.
import { getFinancialYear, isRealDate } from "./fy.js";
import { AppError } from "../utils/AppError.js";

export type Range = { from: string; to: string };

/** 1 April to 31 March of the financial year `date` is in. */
export function financialYearRange(date: string): Range {
  const start = Number(getFinancialYear(date).slice(0, 4));
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

/** ?from=&to= ; a missing one is this financial year's first or last day. */
export function parseRange(query: { from?: unknown; to?: unknown }, today: string): Range {
  const fy = financialYearRange(today);
  const read = (raw: unknown, fallback: string) => {
    if (raw === undefined || raw === "") return fallback;
    if (typeof raw !== "string" || !isRealDate(raw)) throw new AppError(400, "INVALID_DATE", "from and to must be real dates, YYYY-MM-DD.");
    return raw;
  };
  const range = { from: read(query.from, fy.from), to: read(query.to, fy.to) };
  if (range.from > range.to) throw new AppError(400, "INVALID_RANGE", "The start date cannot be after the end date.");
  return range;
}

type Entry = { date: string; type: string; debit: number; credit: number };
export type RangeTotals = { opening: number; debit: number; credit: number; closing: number };

/**
 * `rows` is the whole account, oldest first. Everything before `from` becomes one opening figure.
 * The party's opening balance is money owed BEFORE its date starts, so one dated on `from` goes in it too.
 * opening + debit - credit = closing.
 */
export function cutRange<T extends Entry>(rows: T[], range: Range): { rows: T[]; totals: RangeTotals } {
  const totals = { opening: 0, debit: 0, credit: 0, closing: 0 };
  const inside: T[] = [];
  for (const r of rows) {
    if (r.date > range.to) continue;
    if (r.date < range.from || (r.type === "opening" && r.date === range.from)) {
      totals.opening += r.debit - r.credit;
      continue;
    }
    totals.debit += r.debit;
    totals.credit += r.credit;
    inside.push(r);
  }
  totals.closing = totals.opening + totals.debit - totals.credit;
  return { rows: inside, totals };
}
