import { INBOX_UPLOAD, MB, type InboxItem, type InboxSuggestion } from "@gadaboo/contracts";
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

/** Why these files can't be uploaded to the inbox, or null when they can. Photos are checked after resizing. */
export function uploadProblem(files: readonly Pick<File, "name" | "size">[]): string | null {
  if (!files.length) return "Choose a photo or a PDF to upload.";
  if (files.length > INBOX_UPLOAD.maxFiles) return `Choose up to ${INBOX_UPLOAD.maxFiles} files at a time.`;
  const big = files.find((f) => f.size > INBOX_UPLOAD.maxBytes);
  if (big) return `${big.name} is too big. Files can be up to ${INBOX_UPLOAD.maxBytes / MB} MB.`;
  return null;
}

/** Who sent an item, and how. */
export function sentBy(item: Pick<InboxItem, "source" | "from" | "fromName">): string {
  const who = item.fromName ?? item.from ?? "someone";
  if (item.source === "email") return `Emailed by ${who}`;
  if (item.source === "telegram") return `Sent by ${who} on Telegram`;
  if (item.source === "instagram") return `Sent by ${who} on Instagram`;
  if (item.source === "upload") return `Uploaded by ${item.fromName ?? "someone"}`;
  if (item.source === "seed") return `From the link ${item.fromName ?? "someone"} started the trip with`;
  return `Pasted by ${item.fromName ?? "someone"}`;
}

/**
 * The note under an item, for who is reading it. An editor sees the inbox's own note, which tells them what to do
 * ("Pick a stop to add it to"). Someone who can't add or discard sees what's happening instead: an item still
 * waiting waits for an editor. Notes about what already happened (added, undone, couldn't read it) are the same for
 * everyone.
 */
export function itemNote(item: Pick<InboxItem, "status" | "kind" | "note">, canEdit: boolean): string | null {
  if (canEdit || item.status !== "pending") return item.note;
  if (item.kind === "unknown") return "Nothing to add to the trip was found in this. An editor can add it by hand or discard it.";
  return "Waiting for an editor to add it.";
}
