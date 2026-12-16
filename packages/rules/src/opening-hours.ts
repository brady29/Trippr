/**
 * OpenStreetMap `opening_hours` for the common forms, enough to say "open until 11 pm" on a trip day:
 *
 *   24/7
 *   09:00-18:00                          (every day)
 *   Mo-Fr 09:00-17:00; Sa 10:00-14:00    (later rules replace earlier ones for their days)
 *   Tu-Su 10:00-18:00; Mo off
 *   Mo,We,Fr 10:00-12:00,14:00-18:00
 *   Mo-Sa 18:00-02:00                    (past midnight)
 *   Mo-Fr 09:00-17:00, Sa 10:00-12:00    (a comma before days adds a rule)
 *   10:00+                               (open end: counted to midnight)
 *
 * Public and school holiday rules (PH, SH) are skipped: we don't know the holidays. Anything else (months, weeks,
 * sunrise, dates) gives null, which means "we don't know", never "closed".
 */

/** Minutes after midnight; an interval may run past midnight (end above 1440). */
export type OpenInterval = [start: number, end: number];

/** Opening intervals per weekday, 0 = Sunday ... 6 = Saturday. A day with none is closed. */
export interface OpeningHours {
  days: OpenInterval[][];
  /** "24/7". */
  always: boolean;
}

const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;
const DAY = "(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)";
const SELECTOR = new RegExp(`^(${DAY}(?:\\s*-\\s*${DAY})?(?:\\s*,\\s*${DAY}(?:\\s*-\\s*${DAY})?)*)(?:\\s+|$)`);
const TIME = /^(\d{1,2}):(\d{2})$/;
const UNSUPPORTED = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|week|sunrise|sunset|dawn|dusk|easter)\b|\[|\d{4}/i;

const emptyWeek = (): OpenInterval[][] => Array.from({ length: 7 }, () => []);

function minutes(text: string): number | null {
  const m = TIME.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59 || h > 48) return null;
  return h * 60 + min;
}

/** "Mo-Fr,Su" as weekday numbers; null when it names only holidays. */
function selectorDays(selector: string): number[] | null {
  const out = new Set<number>();
  for (const part of selector.split(",").map((p) => p.trim())) {
    const [from, to] = part.split("-").map((d) => d.trim());
    if (from === "PH" || from === "SH") continue;
    const a = DAYS.indexOf(from as (typeof DAYS)[number]);
    if (a < 0) return null;
    if (!to) {
      out.add(a);
      continue;
    }
    const b = DAYS.indexOf(to as (typeof DAYS)[number]);
    if (b < 0) return null;
    // Mo-Su wraps through the week: Fr-Mo is Fr, Sa, Su, Mo.
    for (let d = a, n = 0; n < 7; d = (d + 1) % 7, n++) {
      out.add(d);
      if (d === b) break;
    }
  }
  return out.size ? [...out] : null;
}

/** "09:00-12:00,13:00-17:00" as intervals; null when a part isn't a time range. */
function timeRanges(text: string): OpenInterval[] | null {
  const out: OpenInterval[] = [];
  for (const part of text.split(",").map((p) => p.trim()).filter(Boolean)) {
    if (part.endsWith("+")) {
      const start = minutes(part.slice(0, -1));
      if (start === null) return null;
      out.push([start, 1440]);
      continue;
    }
    const [a, b, extra] = part.split("-");
    if (a === undefined || b === undefined || extra !== undefined) return null;
    const start = minutes(a);
    let end = minutes(b);
    if (start === null || end === null || start >= 1440) return null;
    if (end <= start) end += 1440;
    out.push([start, end]);
  }
  return out.length ? out : null;
}

/** The week an `opening_hours` value describes, or null when it isn't one of the forms above. */
export function parseOpeningHours(text: string | null | undefined): OpeningHours | null {
  const value = text?.trim();
  if (!value) return null;
  if (/^24\/7$/.test(value)) return { days: Array.from({ length: 7 }, () => [[0, 1440] as OpenInterval]), always: true };
  // A fallback rule ("||") is for when the ones before it don't match: the main ones are enough here.
  const main = value.split("||")[0]!;
  if (UNSUPPORTED.test(main)) return null;
  const days = emptyWeek();
  let applied = false;
  for (const group of main.split(";").map((r) => r.trim()).filter(Boolean)) {
    // "Mo-Fr 09:00-17:00, Sa 10:00-12:00": a comma after a time or "off" and before days starts another rule.
    const rules = group.split(/(?<=\d|\+|off|closed)\s*,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)\b)/);
    for (const [i, raw] of rules.entries()) {
      const rule = raw.replace(/"[^"]*"/g, "").trim();
      if (!rule) continue;
      const sel = SELECTOR.exec(rule);
      const rest = (sel ? rule.slice(sel[0].length) : rule).trim();
      const selected = sel ? selectorDays(sel[1]!) : [0, 1, 2, 3, 4, 5, 6];
      if (selected === null) {
        // Holidays only (PH off, SH 10:00-12:00): skipped, unless the selector didn't read at all.
        if (sel && /^(?:PH|SH)(?:\s*,\s*(?:PH|SH))*$/.test(sel[1]!.trim())) continue;
        return null;
      }
      let intervals: OpenInterval[];
      if (/^(?:off|closed)$/i.test(rest)) intervals = [];
      else {
        const ranges = timeRanges(rest);
        if (!ranges) return null;
        intervals = ranges;
      }
      // Rules after ";" replace what earlier rules said about their days; rules after "," add to it.
      for (const d of selected) days[d] = i === 0 ? [...intervals] : [...days[d]!, ...intervals];
      applied = true;
    }
  }
  if (!applied) return null;
  for (const d of days) d.sort((a, b) => a[0] - b[0]);
  return { days, always: false };
}

/** Open now and until when, or closed and when it opens later today. Times are minutes after midnight. */
export type OpenState = { open: true; until: number | null } | { open: false; opensAt: number | null };

/** Whether a place is open at `minute` (0 to 1439) on `weekday` (0 = Sunday). */
export function openState(hours: OpeningHours, weekday: number, minute: number): OpenState {
  if (hours.always) return { open: true, until: null };
  const today = hours.days[weekday] ?? [];
  const yesterday = hours.days[(weekday + 6) % 7] ?? [];
  // Last night's late opening (Fr 18:00-02:00 is still open at 01:00 on Saturday).
  for (const [, end] of yesterday) if (end > 1440 && minute < end - 1440) return { open: true, until: end - 1440 };
  for (const [start, end] of today) {
    if (minute >= start && minute < end) {
      // Open to midnight and again from midnight tomorrow: say when it really closes, as far as one more day.
      if (end === 1440) {
        const next = (hours.days[(weekday + 1) % 7] ?? []).find(([s]) => s === 0);
        if (next) return { open: true, until: next[1] >= 1440 ? null : next[1] };
      }
      return { open: true, until: end % 1440 };
    }
  }
  const later = today.find(([start]) => start > minute);
  return { open: false, opensAt: later ? later[0] : null };
}

/** "11 pm", "9:30 am", "noon", "midnight". */
export function friendlyTime(minute: number): string {
  const m = ((minute % 1440) + 1440) % 1440;
  if (m === 0) return "midnight";
  if (m === 720) return "noon";
  const h = Math.floor(m / 60);
  const mm = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${mm ? `:${String(mm).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}
