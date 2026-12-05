import { addDays, daysBetween, shortDate } from "./dates";
import { nearbyDayText } from "./flight-signal";
import type { ItineraryDay } from "./itinerary";
import type { NextToBookItem } from "./next-to-book";

/**
 * The daily digest: the few things worth a nudge today, so nobody has to open
 * the app to catch them. Each reminder has a key; the job records the keys it
 * has sent, so the same nudge never goes out twice and a quiet day sends
 * nothing at all.
 *
 *  - Free cancellation ending: 7, 3 and 1 days before, and on the last day.
 *  - The trip getting close: 90, 60, 30, 14, 7, 3 and 1 days out, with the
 *    top things still to book.
 *  - A fare that fell well under its previous low.
 *  - Money still owed between people, 1, 7 and 21 days after the trip ends.
 *  - During the trip, a morning brief: today's tickets, tonight's hotel and
 *    what's planned.
 *  - To-dos coming due: three days before, the day before, on the day, and
 *    once when three days late, naming who still has to do them.
 */

export type ReminderKind = "deadline" | "countdown" | "price" | "settle" | "today" | "todo";

/** Whole dollars with a thousands separator, as fares are written everywhere else: "$1,288", not "$1288". */
const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-CA")}`;

export interface Reminder {
  key: string;
  kind: ReminderKind;
  title: string;
  lines: string[];
  /** Higher first in the digest. */
  urgency: number;
}

export interface PriceDropNotice {
  legId: string;
  cityName: string;
  departDate: string;
  pct: number;
  priceCad: number;
  previousLowCad: number;
  snapshotDate: string;
  /** The day the fare is for, when the planned date had none and a nearby day's was used. */
  priceDate?: string | null;
}

export interface ReminderInput {
  today: string;
  startDate: string;
  /** The day the trip ends (home), when known. */
  endDate: string | null;
  /** Next to book, computed with `today` so cancellation deadlines are included. */
  nextToBook: readonly NextToBookItem[];
  priceDrops?: readonly PriceDropNotice[];
  /** "Cy pays Ana 130.00 CAD" lines; empty when everyone is square. */
  settleUp?: readonly string[];
  /** The current route's itinerary days, for the morning brief during the trip. */
  days?: readonly ItineraryDay[];
  /** Unfinished to-dos with a due date, and who still has to do them. */
  todos?: readonly { id: string; title: string; due: string; waitingOn: readonly string[] }[];
}

const hhmm = (t: string | null | undefined) => (t && /T(\d{2}:\d{2})/.test(t) ? t.match(/T(\d{2}:\d{2})/)![1]! : null);

/** The morning brief for one day of the trip; null on a day with nothing to say. */
export function dayBrief(day: ItineraryDay, totalDays: number): Reminder | null {
  const lines: string[] = [];
  for (const l of day.legs) {
    const when = [hhmm(l.departAt), hhmm(l.arriveAt)].filter(Boolean).join(" → ");
    const what = [l.operator, l.number].filter(Boolean).join(" ");
    lines.push(`${when ? `${when} ` : ""}${l.from.name} to ${l.to.name}${what ? ` (${what})` : ""}${l.status && l.status !== "booked" ? ", not booked yet" : ""}`);
  }
  if (day.stay) lines.push(`Tonight: ${day.stay.name}${day.stay.status !== "booked" ? " (not booked yet)" : ""}`);
  else if (day.cityName) lines.push(`Tonight: no hotel picked in ${day.cityName} yet`);
  const items = [...day.items].sort((a, b) => (a.startTime ?? "99").localeCompare(b.startTime ?? "99"));
  if (items.length) lines.push(`Planned: ${items.map((i) => `${i.startTime ? `${i.startTime} ` : ""}${i.title}`).join(", ")}`);
  if (!lines.length) return null;
  return {
    key: `today:${day.date}`,
    kind: "today",
    title: `Today${day.cityName ? ` in ${day.cityName}` : ""}: day ${day.index} of ${totalDays}`,
    lines,
    urgency: 70,
  };
}

const COUNTDOWN = [90, 60, 30, 14, 7, 3, 1];
const DEADLINE = [7, 3, 1, 0];
const AFTER_TRIP = [1, 7, 21];

/** The smallest milestone at or above `days`, so a missed day still sends the next one once. */
function bucket(days: number, milestones: readonly number[]): number | null {
  const fitting = milestones.filter((m) => days <= m);
  return fitting.length ? Math.min(...fitting) : null;
}

export function buildReminders(input: ReminderInput): Reminder[] {
  const { today } = input;
  const out: Reminder[] = [];

  for (const item of input.nextToBook) {
    if (item.kind !== "deadline") continue;
    const left = daysBetween(today, item.date);
    if (left < 0) continue;
    const b = bucket(left, DEADLINE);
    if (b === null) continue;
    out.push({
      key: `deadline:${item.stopId ?? "home"}:${item.title}:${item.date}:${b}`,
      kind: "deadline",
      title: left === 0 ? `Today is the last day to cancel for free: ${item.title.replace(/^Free cancellation on /, "").replace(/ ends$/, "")}` : `${item.title} ${shortDate(item.date)}`,
      lines: [left === 0 ? "After today the booking is final." : `${left} day${left === 1 ? "" : "s"} left to cancel for free, then it's final.`],
      urgency: 100 - left,
    });
  }

  const toStart = daysBetween(today, input.startDate);
  if (toStart >= 0) {
    const b = bucket(toStart, COUNTDOWN);
    if (b !== null) {
      const open = input.nextToBook.filter((i) => i.kind !== "deadline").slice(0, 3);
      out.push({
        key: `countdown:${input.startDate}:${b}`,
        kind: "countdown",
        title: toStart === 0 ? "The trip starts today" : `${toStart} day${toStart === 1 ? "" : "s"} to go`,
        lines: open.length ? ["Still to book, most pressing first:", ...open.map((i) => `${i.title} (${shortDate(i.date)}): ${i.reasons[0] ?? ""}`.replace(/: $/, ""))] : ["Everything is booked."],
        urgency: 40 - Math.min(30, toStart / 3),
      });
    }
  }

  for (const d of input.priceDrops ?? []) {
    if (d.departDate < today) continue;
    out.push({
      key: `price:${d.legId}:${d.snapshotDate}`,
      kind: "price",
      title: `The fare to ${d.cityName} fell ${Math.round(d.pct)}%`,
      lines: [
        d.priceDate && d.priceDate !== d.departDate
          ? `About ${dollars(d.priceCad)} for ${nearbyDayText(d.priceDate, d.departDate)}, down from a low of ${dollars(d.previousLowCad)}. No fare was found for ${shortDate(d.departDate)}. Cached fares are estimates; check before booking.`
          : `About ${dollars(d.priceCad)} for ${shortDate(d.departDate)}, down from a low of ${dollars(d.previousLowCad)}. Cached fares are estimates; check before booking.`,
      ],
      urgency: 60,
    });
  }

  // To-dos: three days before, the day before, on the day, and once when three days late.
  for (const t of input.todos ?? []) {
    const left = daysBetween(today, t.due);
    const b = left >= 0 ? bucket(left, [3, 1, 0]) : left >= -3 ? -3 : null;
    if (b === null) continue;
    out.push({
      key: `todo:${t.id}:${b}`,
      kind: "todo",
      title: left > 0 ? `Due ${left === 1 ? "tomorrow" : `in ${left} days`}: ${t.title}` : left === 0 ? `Due today: ${t.title}` : `Overdue: ${t.title}`,
      lines: t.waitingOn.length ? [`Still to do: ${t.waitingOn.join(", ")}.`] : [],
      urgency: 65 - left,
    });
  }

  const day = input.days?.find((d) => d.date === today);
  if (day && input.days) {
    const brief = dayBrief(day, input.days.length);
    if (brief) out.push(brief);
  }

  if (input.endDate && input.settleUp?.length) {
    const since = daysBetween(input.endDate, today);
    // Milestones after the trip: the largest one we've passed.
    const passed = AFTER_TRIP.filter((m) => since >= m);
    if (passed.length && since <= AFTER_TRIP[AFTER_TRIP.length - 1]! + 7) {
      const m = Math.max(...passed);
      out.push({
        key: `settle:${input.endDate}:${m}`,
        kind: "settle",
        title: "Settle up from the trip",
        lines: [...input.settleUp, "Mark each payment as paid on the Expenses page."],
        urgency: 50,
      });
    }
  }

  return out.sort((a, b) => b.urgency - a.urgency);
}

/** Reminders not sent before, by key. */
export function unsent(reminders: readonly Reminder[], sentKeys: ReadonlySet<string>): Reminder[] {
  return reminders.filter((r) => !sentKeys.has(r.key));
}

/** The digest as plain text, for Telegram and the text part of an email. */
export function digestText(tripName: string, reminders: readonly Reminder[], link?: string): string {
  const parts = [`${tripName}: today's reminders`, ""];
  for (const r of reminders) {
    parts.push(`• ${r.title}`);
    for (const line of r.lines) parts.push(`  ${line}`);
  }
  if (link) parts.push("", link);
  return parts.join("\n");
}

/** Keys older than this can be forgotten: their dates are long past. */
export function reminderKeyExpired(sentAt: string, today: string, days = 120): boolean {
  return addDays(sentAt.slice(0, 10), days) < today;
}
