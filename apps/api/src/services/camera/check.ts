import type { CameraIdentification, CameraItem, CameraTranslation } from "@gadaboo/contracts";
import { menuFlags, safeWebUrl, urlBackedBy, withoutSafeClaims, type FoodProfile } from "@gadaboo/rules";
import type { RawIdentification, RawTranslation } from "./model";

/**
 * What the camera sends back, checked: plain text of sane length, flags worked out from the member's diet and
 * allergies (never the model's), no sentence that calls a dish safe, and a source link only when it appeared in the
 * search results the model was given.
 */

export const MAX_ITEMS = 60;

/** Plain text, no control characters, at most `max` characters. */
const clean = (v: unknown, max: number): string => {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
};

export function checkTranslation(raw: RawTranslation, food: FoodProfile | null): CameraTranslation {
  const items: CameraItem[] = [];
  for (const item of raw.items) {
    const original = clean(item.original, 200);
    const translated = clean(item.translated, 300);
    if (!original && !translated) continue;
    const dish = item.kind === "dish";
    items.push({
      original,
      translated: withoutSafeClaims(translated) || original,
      note: withoutSafeClaims(clean(item.note, 300)),
      dish,
      flags: dish ? menuFlags({ contains: item.contains.map((s) => clean(s, 60)), mayContain: item.mayContain.map((s) => clean(s, 60)) }, food) : [],
    });
    if (items.length >= MAX_ITEMS) break;
  }
  return { mode: "translate", language: clean(raw.language, 60) || "Unknown", items, checkedDiet: Boolean(food) };
}

const hostTitle = (url: string) => new URL(url).hostname.replace(/^www\./, "");

export function checkIdentification(raw: RawIdentification): CameraIdentification {
  const seen = (raw.seenUrls ?? []).map((u) => safeWebUrl(u)).filter((u): u is string => Boolean(u));
  const given = raw.sourceUrl ? safeWebUrl(raw.sourceUrl) : null;
  const url = given && urlBackedBy(given, seen) ? given : (seen[0] ?? null);
  const title = url ? (clean(raw.titles?.[url], 120) || hostTitle(url)) : null;
  const name = clean(raw.name, 120) || null;
  const summary = withoutSafeClaims(clean(raw.summary, 1200));
  return {
    mode: "whats_this",
    name,
    summary: summary || (name ? "" : "Gadaboo couldn't tell what this is. Try a closer photo, or one with a sign in it."),
    kind: name ? raw.kind : "unknown",
    source: url ? { url, title } : null,
  };
}
