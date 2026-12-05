import { addDays, daysBetween } from "./dates";

/** What a month is usually like in a city: averages over several years of daily records. */
export interface ClimateMonth {
  /** 1 for January. */
  month: number;
  /** Average daily high and low, in °C. */
  highC: number;
  lowC: number;
  /** Rain in an average month, in mm. */
  rainMm: number;
  /** Days with at least 1 mm of rain in an average month. */
  rainDays: number;
}

/** One day of a weather record. A null is a gap in the record. */
export interface DailyWeather {
  /** YYYY-MM-DD. */
  date: string;
  highC: number | null;
  lowC: number | null;
  rainMm: number | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Monthly averages from daily records: the average high and low, and the rain and rainy days (1 mm or more) of an
 * average month. A month with no complete days is left out.
 */
export function monthlyNormals(days: readonly DailyWeather[]): ClimateMonth[] {
  const sums = new Map<number, { n: number; high: number; low: number; rain: number; wet: number; months: Set<string> }>();
  for (const d of days) {
    if (d.highC == null || d.lowC == null || !Number.isFinite(d.highC) || !Number.isFinite(d.lowC)) continue;
    const month = Number(d.date.slice(5, 7));
    if (!(month >= 1 && month <= 12)) continue;
    const s = sums.get(month) ?? { n: 0, high: 0, low: 0, rain: 0, wet: 0, months: new Set<string>() };
    s.n++;
    s.high += d.highC;
    s.low += d.lowC;
    s.rain += d.rainMm ?? 0;
    if ((d.rainMm ?? 0) >= 1) s.wet++;
    s.months.add(d.date.slice(0, 7));
    sums.set(month, s);
  }
  return [...sums]
    .sort((a, b) => a[0] - b[0])
    .map(([month, s]) => ({
      month,
      highC: round1(s.high / s.n),
      lowC: round1(s.low / s.n),
      rainMm: Math.round(s.rain / s.months.size),
      rainDays: round1(s.wet / s.months.size),
    }));
}

const MONTH_DAYS = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export interface StayClimate {
  /** The usual daily high and low over the stay, in whole °C. */
  highC: number;
  lowC: number;
  /** Days of the stay, counting the day you arrive and the day you leave. */
  days: number;
  /** How many of them usually see rain. */
  rainyDays: number;
  /** Months the stay touches, 1 for January, in order. */
  months: number[];
  /** Worth a second look: hot (highs of 32° or more), cold (highs of 5° or less). */
  feel: "hot" | "cold" | null;
  /** Rain on about half the days or more. */
  wet: boolean;
}

/**
 * What a stay's dates are usually like, from the city's monthly averages: each day of the stay counts with its
 * month's figures, so a stay across two months is a blend. Null when a month of the stay has no figures.
 */
export function stayClimate(months: readonly ClimateMonth[], arrive: string, depart: string): StayClimate | null {
  const byMonth = new Map(months.map((m) => [m.month, m]));
  const days = Math.min(Math.max(daysBetween(arrive, depart), 0) + 1, 120);
  let high = 0;
  let low = 0;
  let rainy = 0;
  const touched: number[] = [];
  for (let i = 0; i < days; i++) {
    const month = Number(addDays(arrive, i).slice(5, 7));
    const m = byMonth.get(month);
    if (!m) return null;
    if (!touched.includes(month)) touched.push(month);
    high += m.highC;
    low += m.lowC;
    rainy += m.rainDays / MONTH_DAYS[month - 1]!;
  }
  const highC = Math.round(high / days);
  return {
    highC,
    lowC: Math.round(low / days),
    days,
    rainyDays: Math.min(days, Math.round(rainy)),
    months: touched,
    feel: highC >= 32 ? "hot" : highC <= 5 ? "cold" : null,
    wet: rainy / days >= 0.45,
  };
}

/** "May" or "May and June". */
export function stayMonthsText(c: StayClimate): string {
  const names = c.months.map((m) => MONTH_NAMES[m - 1]!);
  return names.length <= 2 ? names.join(" and ") : `${names[0]} to ${names[names.length - 1]}`;
}

/** The short line on a stop: "23° / 15° · rain 2 of 5 days". */
export function stayClimateChip(c: StayClimate): string {
  return `${c.highC}° / ${c.lowC}° · rain ${c.rainyDays} of ${c.days} day${c.days === 1 ? "" : "s"}`;
}

/** The sentence behind it: "Usually about 23° by day and 15° at night in May, with rain on about 2 of your 5 days." */
export function stayClimateText(c: StayClimate): string {
  return `Usually about ${c.highC}° by day and ${c.lowC}° at night in ${stayMonthsText(c)}, with rain on about ${c.rainyDays} of your ${c.days} day${c.days === 1 ? "" : "s"}.`;
}
