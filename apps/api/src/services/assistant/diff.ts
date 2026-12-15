import type { ActivityRef, AssistantChange, AssistantDiff, AssistantDiffRow, Hub, Leg, RouteView } from "@gadaboo/contracts";
import { computeSchedule, shortDate } from "@gadaboo/rules";
import { MODE_LABEL } from "./proposals";

/**
 * Before/after views for suggested changes, the pure part. Each view shows the
 * part of the plan a change touches (the stops and their dates, one stop's
 * plan, a city's ideas, the tickets to a stop) as it is now and as it would be
 * after Apply, so the member sees what moves before they approve it.
 */

/** Lines kept on either side of a change; the rest are summed up in `more`. */
const CONTEXT = 3;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const same = (row: AssistantDiffRow) => row.before !== null && row.before === row.after;

/** Keeps the changed rows and a few unchanged ones around them. */
export function trimRows(rows: AssistantDiffRow[], noun: string): { rows: AssistantDiffRow[]; more: string | null } {
  const changed = rows.map((r, i) => (same(r) ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return { rows, more: null };
  const keep = rows.map((_r, i) => changed.some((c) => Math.abs(c - i) <= CONTEXT));
  const kept = rows.filter((_r, i) => keep[i]);
  const hidden = rows.length - kept.length;
  return { rows: kept, more: hidden ? `${plural(hidden, noun)} unchanged` : null };
}

interface StopLine {
  id: string;
  cityName: string;
  nights: number;
}

/** "Tokyo · May 11 – May 15 · 4 nights" for every stop, with dates worked out from the trip start. */
function stopLines(startDate: string, stops: StopLine[]): Map<string, string> {
  // Only the nights matter for dates; the country is for visa rules, which this doesn't run.
  const schedule = computeSchedule(startDate, stops.map((s) => ({ ...s, countryIso: "", countryName: "" })));
  return new Map(
    schedule.stops.map(({ stop, arrive, depart }) => [stop.id, `${stop.cityName} · ${shortDate(arrive)} – ${shortDate(depart)} · ${plural(stop.nights, "night")}`]),
  );
}

function stopsDiff(view: RouteView, after: StopLine[]): AssistantDiff {
  const start = view.trip.startDate;
  const before: StopLine[] = view.stops.map((s) => ({ id: s.id, cityName: s.city.name, nights: s.nights }));
  const was = stopLines(start, before);
  const now = stopLines(start, after);
  const rows = after.map((s) => ({ before: was.get(s.id) ?? null, after: now.get(s.id)! }));
  const home = (lines: StopLine[]) => computeSchedule(start, lines.map((s) => ({ ...s, countryIso: "", countryName: "" }))).returnDate;
  const homeBefore = home(before);
  const homeAfter = home(after);
  rows.push({ before: `Home · ${shortDate(homeBefore)}`, after: `Home · ${shortDate(homeAfter)}` });
  const trimmed = trimRows(rows, "stop");
  return { title: `Route stops · ${view.route.name}`, ...trimmed };
}

function activityLine(a: Pick<ActivityRef, "title" | "day" | "startTime" | "durationMin">): string {
  const when = [a.day ? `day ${a.day}` : "no day yet", a.startTime ?? null, a.durationMin ? `${a.durationMin} min` : null].filter(Boolean).join(", ");
  return `${a.title} · ${when}`;
}

/** Day first, then start time, then title, so the list reads like the day. */
const byDay = (a: ActivityRef, b: ActivityRef) =>
  (a.day ?? 99) - (b.day ?? 99) || (a.startTime ?? "99").localeCompare(b.startTime ?? "99") || a.title.localeCompare(b.title);

const hubName = (hub: Pick<Hub, "name" | "code"> | undefined) => (hub ? (hub.code ? `${hub.name} (${hub.code})` : hub.name) : "?");

function legLine(l: { mode: Leg["mode"]; number?: string | null; departAt?: string | null; status: string }, from: string, to: string): string {
  const when = l.departAt ? `${shortDate(l.departAt.slice(0, 10))} ${l.departAt.slice(11, 16)}` : null;
  return [`${MODE_LABEL[l.mode]} ${from} → ${to}`, l.number ?? null, when, l.status].filter(Boolean).join(" · ");
}

export interface DiffFacts {
  /** The route the change is checked against; null when only city ideas are shown again (add_activity). */
  view: RouteView | null;
  activities: { id: string; title: string; cityCode: string }[];
  cities: Map<string, { code: string; name: string }>;
  hubs: Map<string, Hub>;
}

/**
 * The before/after view for one checked change, or null when there is none to
 * show. `change` is exactly what Apply will send.
 */
export function diffFor(change: AssistantChange, facts: DiffFacts): AssistantDiff | null {
  const { view } = facts;
  // Every change but a new idea shows part of the route.
  if (!view && change.kind !== "add_activity") return null;
  switch (change.kind) {
    case "set_nights": {
      const after = view!.stops.map((s) => ({ id: s.id, cityName: s.city.name, nights: s.id === change.stopId ? change.nights : s.nights }));
      return stopsDiff(view!, after);
    }
    case "add_stop": {
      const lines: StopLine[] = view!.stops.map((s) => ({ id: s.id, cityName: s.city.name, nights: s.nights }));
      const at = change.afterStopId ? lines.findIndex((s) => s.id === change.afterStopId) + 1 : lines.length;
      const cityName = facts.cities.get(change.cityCode)?.name ?? change.cityCode;
      lines.splice(at, 0, { id: "__new__", cityName, nights: change.nights });
      return stopsDiff(view!, lines);
    }
    case "plan_activity": {
      const stop = view!.stops.find((s) => s.id === change.stopId);
      if (!stop) return null;
      const title = stop.planned.find((a) => a.id === change.activityId)?.title ?? facts.activities.find((a) => a.id === change.activityId)?.title ?? "Activity";
      const current = stop.planned.find((a) => a.id === change.activityId);
      const updated: ActivityRef = {
        id: change.activityId,
        title,
        day: change.day ?? current?.day ?? null,
        startTime: change.startTime ?? current?.startTime ?? null,
        durationMin: change.durationMin ?? current?.durationMin ?? null,
      };
      const after = [...stop.planned.filter((a) => a.id !== change.activityId), updated].sort(byDay);
      const rows = after.map((a) => {
        const was = stop.planned.find((b) => b.id === a.id);
        return { before: was ? activityLine(was) : null, after: activityLine(a) };
      });
      return { title: `Planned in ${stop.city.name}`, ...trimRows(rows, "activity") };
    }
    case "add_activity": {
      const cityName = facts.cities.get(change.cityCode)?.name ?? change.cityCode;
      const existing = facts.activities.filter((a) => a.cityCode === change.cityCode).map((a) => a.title);
      const shown = existing.slice(0, CONTEXT);
      const rows: AssistantDiffRow[] = [...shown.map((t) => ({ before: t, after: t })), { before: null, after: change.title }];
      const hidden = existing.length - shown.length;
      return { title: `${cityName} ideas`, rows, more: hidden ? `${plural(hidden, "idea")} unchanged` : null };
    }
    case "add_leg": {
      const stop = view!.stops.find((s) => s.id === change.stopId);
      if (!stop) return null;
      const hubById = new Map([...facts.hubs.values()].map((h) => [h.id, h]));
      const rows: AssistantDiffRow[] = stop.legs.map((l) => {
        const line = legLine(l, hubName(l.from), hubName(l.to));
        return { before: line, after: line };
      });
      rows.push({ before: null, after: legLine(change, hubName(hubById.get(change.from.id)), hubName(hubById.get(change.to.id))) });
      return { title: `Getting to ${stop.city.name}`, ...trimRows(rows, "ticket") };
    }
  }
}
