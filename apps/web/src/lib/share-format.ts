import type { GalleryLength, PublicSharePlan } from "@gadaboo/contracts";

/**
 * Words and numbers for shared trips (feature 13): the public page at /t/<slug>, its link preview and the gallery.
 * Pure, so the server pages, the preview image and the tests share them.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 days · 5 cities". */
export function tripLength(trip: { days: number; cityCount: number }): string {
  return `${plural(trip.days, "day")} · ${plural(trip.cityCount, "city", "cities")}`;
}

/** "Copied 14 times", "Copied once", or nothing before the first copy. */
export function copiedTimes(copies: number): string | null {
  if (copies <= 0) return null;
  return copies === 1 ? "Copied once" : `Copied ${copies} times`;
}

/** "Day 2 · 18:30", "Day 1", or nothing when it has no day. */
export function planWhen(plan: Pick<PublicSharePlan, "day" | "startTime">): string | null {
  if (plan.day == null) return plan.startTime ?? null;
  return plan.startTime ? `Day ${plan.day} · ${plan.startTime}` : `Day ${plan.day}`;
}

/** "Days 5 to 9" for a stop's nights on the trip, counted from day 1. */
export function stopDays(stop: { dayOffset: number; nights: number }): string {
  const first = stop.dayOffset + 1;
  const last = stop.dayOffset + stop.nights + 1;
  return stop.nights === 0 ? `Day ${first}` : `Days ${first} to ${last}`;
}

/** "$4,200" in Canadian dollars, rounded to the nearest $100 above $1,000 (it is a rough figure). */
export function roughDollars(cad: number): string {
  const rounded = cad >= 1000 ? Math.round(cad / 100) * 100 : Math.round(cad / 10) * 10;
  return `$${rounded.toLocaleString("en-CA")}`;
}

export const GALLERY_LENGTH_LABEL: Record<GalleryLength, string> = {
  short: "Up to a week",
  medium: "One to two weeks",
  long: "More than two weeks",
};

/** The gallery's address with its filters, leaving out the ones not set. */
export function galleryHref(filter: { country?: string | null; length?: GalleryLength | null }): string {
  const q = new URLSearchParams();
  if (filter.country) q.set("country", filter.country);
  if (filter.length) q.set("length", filter.length);
  const s = q.toString();
  return s ? `/trips/popular?${s}` : "/trips/popular";
}

/** A gallery filter value from the address, or null when it isn't one. */
export function galleryFilter(params: { country?: string | string[]; length?: string | string[] }): { country: string | null; length: GalleryLength | null } {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const country = one(params.country).toUpperCase();
  const length = one(params.length);
  return {
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    length: length === "short" || length === "medium" || length === "long" ? length : null,
  };
}

/** Today in the visitor's time zone plus `days`, as YYYY-MM-DD: the date a copy starts on unless they pick one. */
export function defaultStart(today: Date = new Date(), days = 60): string {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Tones for countries on a shared trip's strip, in the order they first appear (the public page has no stored colours). */
const STRIP_TONES = ["#2f6f8f", "#b5562b", "#4f7a3a", "#8a5a99", "#9a7b2f", "#3d5a99", "#a23f55", "#2f8a7a"];
export function stripTones(isos: string[]): Map<string, string> {
  const tones = new Map<string, string>();
  for (const iso of isos) if (!tones.has(iso)) tones.set(iso, STRIP_TONES[tones.size % STRIP_TONES.length]!);
  return tones;
}
