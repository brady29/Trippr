/**
 * Today as YYYY-MM-DD on the calendar of the person looking at the screen.
 * `toISOString()` gives the UTC date, which is already tomorrow on a Canadian evening.
 */
export function localToday(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
