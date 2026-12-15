import type { InboxItem, InboxSuggestion } from "@gadaboo/contracts";
import { EXPENSE_CATEGORY_LABEL, formatMoney } from "@gadaboo/rules";
import { formatLegTime } from "./leg-time";

/** The trip inbox's text, kept apart from the page so it can be tested. */

const MODE: Record<string, string> = { flight: "Flight", hsr: "High-speed train", train: "Train", road: "Bus or road", boat: "Boat" };
const money = (n: number | null | undefined) => (n == null ? null : `$${Math.round(n).toLocaleString()}`);

/** The short facts under a suggestion. Booking references and seats only for those allowed to see them. */
export function suggestionFacts(s: InboxSuggestion, canSeePrivate: boolean): string[] {
  const bits: (string | null | undefined)[] = [];
  if (s.kind === "leg") {
    bits.push(
      MODE[s.mode] ?? s.mode,
      [s.operator, s.number].filter(Boolean).join(" ") || null,
      s.departAt ? `Departs ${formatLegTime(s.departAt)}` : null,
      s.arriveAt ? `Arrives ${formatLegTime(s.arriveAt)}` : null,
      money(s.pricePerPersonCad) ? `${money(s.pricePerPersonCad)} pp` : null,
      canSeePrivate && s.bookingRef ? `Ref ${s.bookingRef}` : null,
      canSeePrivate && s.seat ? `Seat ${s.seat}` : null,
    );
  } else if (s.kind === "stay") {
    bits.push(
      s.areaName,
      s.checkIn && s.checkOut ? `${s.checkIn} → ${s.checkOut}` : null,
      s.rooms ? `${s.rooms} room${s.rooms === 1 ? "" : "s"}` : null,
      money(s.perNightCad) ? `${money(s.perNightCad)} a room a night` : null,
      canSeePrivate && s.bookingRef ? `Ref ${s.bookingRef}` : null,
    );
  } else if (s.kind === "expense") {
    bits.push(formatMoney(s.amount, s.currency), EXPENSE_CATEGORY_LABEL[s.category], s.date, s.note);
  } else {
    bits.push(s.tags.length ? s.tags.join(", ") : null, money(s.costCad));
  }
  return bits.filter((b): b is string => Boolean(b));
}

/** Items that still need someone (waiting or failed) and those that are done, in the order they came. */
export function inboxGroups(items: readonly InboxItem[]) {
  return {
    waiting: items.filter((i) => i.status === "pending" || i.status === "failed"),
    done: items.filter((i) => i.status === "applied" || i.status === "dismissed"),
    added: items.filter((i) => i.status === "applied").length,
  };
}
