import { addDays } from "./dates";
import type { CountryEntry, EntryKind, RuleStop, Schedule, VisaEntry, VisaRule, VisaSummary } from "./types";

/**
 * Group consecutive stops in the same country into one entry. A China stop,
 * then Hong Kong, then China again is two China entries, because Hong Kong
 * is a separate immigration zone.
 */
export function countryEntries<S extends RuleStop>(schedule: Schedule<S>): CountryEntry[] {
  const entries: CountryEntry[] = [];
  let current: CountryEntry | undefined;
  for (const { stop, arrive, depart } of schedule.stops) {
    if (current && current.countryIso === stop.countryIso) {
      current.stopIds.push(stop.id);
      current.cities.push(stop.cityName);
      current.depart = depart;
      current.nights += stop.nights;
      current.days = current.nights + 1;
      continue;
    }
    current = {
      countryIso: stop.countryIso,
      countryName: stop.countryName,
      stopIds: [stop.id],
      cities: [stop.cityName],
      arrive,
      depart,
      nights: stop.nights,
      days: stop.nights + 1,
    };
    entries.push(current);
  }
  return entries;
}

/**
 * Consecutive stops in any of `members` as one entry: crossing from France to Italy is not a border check in the
 * Schengen area, so it stays one entry.
 */
function zoneEntries<S extends RuleStop>(schedule: Schedule<S>, members: ReadonlySet<string>, id: string, name: string): CountryEntry[] {
  const entries: CountryEntry[] = [];
  let current: CountryEntry | undefined;
  let last = -2;
  schedule.stops.forEach(({ stop, arrive, depart }, i) => {
    if (!members.has(stop.countryIso)) return;
    if (current && last === i - 1) {
      current.stopIds.push(stop.id);
      current.cities.push(stop.cityName);
      current.depart = depart;
      current.nights += stop.nights;
      current.days = current.nights + 1;
    } else {
      current = { countryIso: id, countryName: name, stopIds: [stop.id], cities: [stop.cityName], arrive, depart, nights: stop.nights, days: stop.nights + 1 };
      entries.push(current);
    }
    last = i;
  });
  return entries;
}

/** Every day from `from` to `to`, inclusive (YYYY-MM-DD). */
function daysFrom(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Each entry's days against the limit: its own, or with a rolling window every day present in the window ending on its last day. */
function countUsed(entries: CountryEntry[], limit: number, windowDays?: number): VisaEntry[] {
  if (!windowDays) return entries.map((e) => ({ ...e, usedDays: e.days, overLimit: e.days > limit }));
  // A day counts once, even when one entry ends and the next starts on it.
  const present = new Set(entries.flatMap((e) => daysFrom(e.arrive, e.depart)));
  return entries.map((e) => {
    const start = addDays(e.depart, -(windowDays - 1));
    let used = 0;
    for (const d of present) if (d >= start && d <= e.depart) used++;
    return { ...e, usedDays: used, overLimit: used > limit };
  });
}

/**
 * Entries for every country that has an entry rule, flagged against the days it allows. Countries that share a zone
 * (the Schengen area) come out as one summary for the zone, counting days across all of its countries.
 */
export function visaSummaries<S extends RuleStop>(schedule: Schedule<S>): VisaSummary[] {
  const groups = new Map<string, { name: string; rule: VisaRule; members: Set<string> }>();
  for (const { stop } of schedule.stops) {
    const rule = stop.visaRule;
    if (!rule || !Number.isFinite(rule.visaFreeDays)) continue;
    const key = rule.zone ? rule.zone.toUpperCase() : stop.countryIso;
    const group = groups.get(key) ?? { name: rule.zone ? (rule.zoneName ?? rule.zone) : stop.countryName, rule, members: new Set<string>() };
    group.members.add(stop.countryIso);
    groups.set(key, group);
  }
  const entries = countryEntries(schedule);
  return [...groups].map(([iso, { name, rule, members }]) => ({
    countryIso: iso,
    countryName: name,
    limitDays: rule.visaFreeDays,
    ...(rule.entriesUntil ? { entriesUntil: rule.entriesUntil } : {}),
    kind: rule.kind ?? "visa-free",
    ...(rule.passport ? { passport: rule.passport } : {}),
    ...(rule.note ? { note: rule.note } : {}),
    ...(rule.arrivalForm ? { arrivalForm: rule.arrivalForm } : {}),
    ...(rule.sourceUrl ? { sourceUrl: rule.sourceUrl } : {}),
    ...(rule.checkedOn ? { checkedOn: rule.checkedOn } : {}),
    ...(rule.untilNote ? { untilNote: rule.untilNote } : {}),
    ...(rule.zone ? { zone: rule.zone, members: [...members] } : {}),
    ...(rule.windowDays ? { windowDays: rule.windowDays } : {}),
    entries: countUsed(
      rule.zone ? zoneEntries(schedule, members, iso, name) : entries.filter((e) => e.countryIso === iso),
      rule.visaFreeDays,
      rule.windowDays,
    ),
  }));
}

/** The summary that covers a country: its own, or its zone's. */
export function visaSummaryFor(summaries: readonly VisaSummary[], countryIso: string): VisaSummary | undefined {
  return summaries.find((v) => v.countryIso === countryIso || v.members?.includes(countryIso));
}

const ENTRY_WORDS: Record<EntryKind, string> = {
  "visa-free": "Visa-free",
  eta: "Travel authorisation online before you go",
  "e-visa": "E-visa before you go",
  "visa-on-arrival": "Visa on arrival",
  "visa-required": "Visa from the embassy before you go",
};

/** "Visa-free", "E-visa before you go": what getting in takes, in a few words. */
export const entryKindLabel = (kind: EntryKind): string => ENTRY_WORDS[kind];

/**
 * Whether coming back into a country a second time is worth a warning: it is where each entry is a short stay of
 * its own (30 days or less), where the visa-free policy has an end date, or where each entry needs a visa. A travel
 * authorisation (ETA) covers many trips. Where days are counted over a rolling window (Schengen's 90 in 180), coming
 * back gives no new days, and the days check already counts them all.
 */
export function reentryMatters(country: Pick<VisaSummary, "limitDays" | "kind" | "entriesUntil" | "windowDays">): boolean {
  if (country.entriesUntil) return true;
  if (country.windowDays) return false;
  return (country.kind !== "visa-free" && country.kind !== "eta") || country.limitDays <= 30;
}
