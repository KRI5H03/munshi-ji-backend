export const dateRules = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date in YYYY-MM-DD: 2026-02-30 and 2026-13-01 are not; 2028-02-29 is (leap year). */
export function isRealDate(date: string): boolean {
  if (!dateRules.test(date)) return false;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  if (y < 1900 || m < 1 || m > 12 || d < 1) return false;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate(); // day 0 of next month = last day of this one
  return d <= daysInMonth;
}

export function getFinancialYear(date: string): string {
  if (!dateRules.test(date))
    throw new Error(
      `getFinancialYear: invalid date ${date}. Expected YYYY-MM-DD.`,
    );
  const month: string = date.substring(5, 7);
  const year: string = date.substring(0, 4);
  const m = Number(month);
  const y = Number(year);
  if (!(m >= 1 && m <= 12)) {
    throw new Error(
      `getFinancialYear: invalid month in ${date}. Expected 01 to 12.`,
    );
  }
  const sty = m >= 4 ? y : y - 1;
  const eny = String((sty + 1) % 100).padStart(2, "0");

  return sty + "-" + eny;
}
