import type { CountryEntry, EntryKind, RuleStop, Schedule, VisaRule, VisaSummary } from "./types";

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

/** Entries for every country that has an entry rule, flagged against the days it allows. */
export function visaSummaries<S extends RuleStop>(schedule: Schedule<S>): VisaSummary[] {
  const rules = new Map<string, { name: string; rule: VisaRule }>();
  for (const { stop } of schedule.stops) {
    const rule = stop.visaRule;
    if (rule && Number.isFinite(rule.visaFreeDays) && !rules.has(stop.countryIso)) rules.set(stop.countryIso, { name: stop.countryName, rule });
  }
  const entries = countryEntries(schedule);
  return [...rules].map(([iso, { name, rule }]) => ({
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
    entries: entries
      .filter((e) => e.countryIso === iso)
      .map((e) => ({ ...e, overLimit: e.days > rule.visaFreeDays })),
  }));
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
 * its own (30 days or less), where the visa-free policy has an end date, or where each entry needs a visa.
 */
export function reentryMatters(country: Pick<VisaSummary, "limitDays" | "kind" | "entriesUntil">): boolean {
  return country.kind !== "visa-free" || country.limitDays <= 30 || Boolean(country.entriesUntil);
}
