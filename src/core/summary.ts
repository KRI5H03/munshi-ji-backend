// The Summary page: which months a financial year, a quarter or a month covers, and how months add up.
// Months are "YYYY-MM"; the year is April to March. All money is whole paise.
import { AppError } from "../utils/AppError.js";
import { getFinancialYear } from "./fy.js";
import { monthRange } from "./payments.js";
import { NO_GST, gstTotal, settleMonths, type Gst, type GstMonth } from "./gst-credit.js";

export type MonthFigures = {
  bills: number; // how many; a month may hold only payments
  sales: number; // bill totals, GST included
  purchases: number;
  received: number; // money only, no kasar
  paid: number;
  collected: Gst; // GST on sales
  credit: Gst; // GST on purchases
};

/** What the tables show. */
export type Figures = { sales: number; purchases: number; received: number; paid: number; gstCollected: number; gstPaid: number };

export const noFigures = (): MonthFigures => ({ bills: 0, sales: 0, purchases: 0, received: 0, paid: 0, collected: { ...NO_GST }, credit: { ...NO_GST } });

const figuresOf = (m: MonthFigures): Figures => ({
  sales: m.sales,
  purchases: m.purchases,
  received: m.received,
  paid: m.paid,
  gstCollected: gstTotal(m.collected),
  gstPaid: gstTotal(m.credit),
});

export function addFigures(rows: Figures[]): Figures {
  const sum = { sales: 0, purchases: 0, received: 0, paid: 0, gstCollected: 0, gstPaid: 0 };
  for (const r of rows) for (const k of Object.keys(sum) as (keyof Figures)[]) sum[k] += r[k];
  return sum;
}

export const fyOfMonth = (month: string): string => getFinancialYear(`${month}-01`);

export function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${String(y + 1).padStart(4, "0")}-01` : `${month.slice(0, 5)}${String(m + 1).padStart(2, "0")}`;
}

/** "2026-27" as it is, anything else is a 400. */
export function parseFy(raw: unknown): string {
  if (typeof raw === "string" && /^(1[89]|[2-9]\d)\d{2}-\d{2}$/.test(raw) && getFinancialYear(`${raw.slice(0, 4)}-04-01`) === raw) return raw;
  throw new AppError(400, "INVALID_YEAR", "The year must look like 2026-27.");
}

/** April to March. */
export function fyMonths(fy: string): string[] {
  const out = [`${fy.slice(0, 4)}-04`];
  while (out.length < 12) out.push(nextMonth(out.at(-1)!));
  return out;
}

export type Period = { fy: string; period: string; from: string; to: string; months: string[] };

/** One month ("2026-12"), one quarter ("q1" is April to June) or the whole "year" of a financial year. */
export function parsePeriod(fy: string, raw: unknown): Period {
  const all = fyMonths(fy);
  let months: string[] = [];
  if (raw === "year") months = all;
  else if (typeof raw === "string" && /^q[1-4]$/.test(raw)) months = all.slice(Number(raw[1]) * 3 - 3, Number(raw[1]) * 3);
  else if (typeof raw === "string" && all.includes(raw)) months = [raw];
  if (months.length === 0) throw new AppError(400, "INVALID_PERIOD", `Choose a month, a quarter (q1 to q4) or the year of ${fy}.`);
  return { fy, period: raw as string, from: `${months[0]}-01`, to: monthRange(`${months.at(-1)}-01`).to, months };
}

/**
 * The financial years that have anything in them, newest first. Once GST to pay has begun, also the year of
 * the opening credit and this year: credit carried into them shows there before their first bill.
 */
export function yearRows(byMonth: Map<string, MonthFigures>, opening: { month: string } | null, thisMonth: string): (Figures & { fy: string })[] {
  const begun = opening !== null || [...byMonth.values()].some((f) => f.bills > 0);
  const months = [...byMonth.keys(), ...(opening ? [opening.month] : []), ...(begun ? [thisMonth] : [])];
  const years = [...new Set(months.map(fyOfMonth))].sort().reverse();
  return years.map((fy) => ({ fy, ...addFigures(fyMonths(fy).flatMap((m) => byMonth.get(m) ?? []).map(figuresOf)) }));
}

/** April to March (empty months too), the four quarters, and the total of all of them. */
export function yearTable(byMonth: Map<string, MonthFigures>, fy: string) {
  const months = fyMonths(fy).map((month) => ({ month, ...figuresOf(byMonth.get(month) ?? noFigures()) }));
  const quarters = [1, 2, 3, 4].map((n) => ({ quarter: `q${n}`, ...addFigures(months.slice(n * 3 - 3, n * 3)) }));
  return { months, quarters, total: addFigures(months) };
}

export type GstRow = GstMonth & { month: string };

/**
 * GST to pay for every month, in order: from the opening credit's month, or from the first bill's month with
 * no credit when none is set, up to this month (or the last bill's month, if that is later).
 */
export function gstRows(byMonth: Map<string, MonthFigures>, opening: (Gst & { month: string }) | null, thisMonth: string): GstRow[] {
  const withBills = [...byMonth].filter(([, f]) => f.bills > 0).map(([m]) => m).sort();
  const first = opening?.month ?? withBills[0];
  if (!first) return [];
  const last = [thisMonth, withBills.at(-1) ?? thisMonth].sort().at(-1)!;
  if (first > last) return [];
  const months: { month: string; collected: Gst; purchase: Gst }[] = [];
  for (let m = first; ; m = nextMonth(m)) {
    const f = byMonth.get(m);
    months.push({ month: m, collected: f?.collected ?? NO_GST, purchase: f?.credit ?? NO_GST });
    if (m === last) break;
  }
  return settleMonths(months, opening ? { cgst: opening.cgst, sgst: opening.sgst, igst: opening.igst } : NO_GST);
}
