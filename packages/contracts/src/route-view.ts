import {
  computeBudget,
  effectiveStopCosts,
  estimateRoute,
  runChecks,
  tripStyle,
  type BudgetStyle,
  type RuleLeg,
  type RulePlace,
  type RuleStop,
} from "@gadaboo/rules";
import type { ActivityRef, RouteView, StopView } from "./dto";
import type { Leg } from "./explorer";
import type { AddStopBody, PatchStopBody, PlanBody } from "./schemas";

/**
 * The one way a Route draft becomes a Route view, shared by the API (every
 * response) and the browser (Previews, the comfort sliders). The rules module
 * works out dates, Checks, Budget and Estimate; this module decides what it
 * is given, including every Leg label.
 */

/** A Stop with nothing worked out: no position, no dates. */
export type StopDraft = Omit<StopView, "order" | "arrive" | "depart">;

/** A Route with nothing worked out: Stops in route order, their Legs, Stays and plans, the home Legs and the Trip. */
export type RouteDraft = Omit<RouteView, "stops" | "checks" | "budget" | "estimate" | "plannedCostCad"> & { stops: StopDraft[] };

/** A Stop as the rules see it, with how it is reached and the Stop as the Route view shows it. */
export type RuleRouteStop = RuleStop & { arriveMode: StopView["arriveMode"]; view: StopView };

/** The Route as the rules see it: what planNights, planInsert, fixesFor, describeAnchors and nextToBook take. */
export interface RuleRoute {
  startDate: string;
  latestReturn: string | null;
  stops: RuleRouteStop[];
  home: RuleLeg[];
}

export interface DeriveOptions {
  /** Overrides the Trip's saved comfort style for the Estimate only (the sliders, while dragging). */
  style?: Partial<BudgetStyle>;
}

const MODE_WORD: Record<string, string> = {
  flight: "Flight",
  hsr: "High-speed train",
  train: "Train",
  maglev: "Maglev",
  boat: "Boat",
  road: "Road",
};

/**
 * The Leg label: the one name a Leg goes by in Checks, Anchors and Next to book. The mode word and the ticket
 * ("Flight AC 123"), or the mode word and where it goes when it has no number ("Flight Tokyo → Kyoto").
 */
export function legLabel(leg: Pick<Leg, "mode" | "operator" | "number" | "from" | "to">): string {
  const ticket = [leg.operator, leg.number].filter(Boolean).join(" ");
  return `${MODE_WORD[leg.mode] ?? leg.mode} ${ticket || `${leg.from.name} → ${leg.to.name}`}`;
}

/** A ticket's station or airport, as the rules see it: enough to tell which city it is in. */
const rulePlace = (hub: Leg["from"]): RulePlace => ({ name: hub.name, cityName: hub.cityName ?? null, lat: hub.lat, lon: hub.lon });

const ruleLeg = (l: Leg): RuleLeg => ({
  id: l.id,
  label: legLabel(l),
  departAt: l.departAt ?? null,
  arriveAt: l.arriveAt ?? null,
  status: l.status,
  freeCancelUntil: l.freeCancelUntil ?? null,
  from: rulePlace(l.from),
  to: rulePlace(l.to),
});

const ruleStop = (s: StopDraft): RuleStop & { arriveMode: StopView["arriveMode"] } => ({
  id: s.id,
  nights: s.nights,
  cityName: s.city.name,
  lat: s.city.lat ?? null,
  lon: s.city.lon ?? null,
  countryIso: s.country.iso,
  countryName: s.country.name,
  visaRule: s.country.visaRule ?? null,
  planned: s.planned,
  arriveMode: s.arriveMode,
  legs: (s.legs ?? []).map(ruleLeg),
  // Only a booked stay carries the dates it was booked for.
  stays: (s.stays ?? []).map((st) => ({
    hotelId: st.hotel.id,
    name: st.hotel.name,
    status: st.status,
    arrive: st.arrive ?? null,
    depart: st.depart ?? null,
    freeCancelUntil: st.freeCancelUntil ?? null,
  })),
});

/** A Stop without what is worked out, so stale dates and positions never leak through. */
function stopDraft(s: StopDraft | StopView): StopDraft {
  const { order: _order, arrive: _arrive, depart: _depart, ...draft } = s as StopView;
  return draft;
}

/**
 * Works out a Route view from a Route draft. A Route view is accepted too, and what it had worked out is ignored,
 * so deriving a derived view changes nothing. Pure: no clock, no I/O.
 */
export function deriveRoute(draft: RouteDraft | RouteView, options: DeriveOptions = {}): { view: RouteView; rules: RuleRoute } {
  const { trip } = draft;
  const input = draft.stops.map((s) => ({ ...ruleStop(s), draft: stopDraft(s) }));
  const home = (draft.homeLegs ?? []).map(ruleLeg);
  const result = runChecks(trip.startDate, input, home, trip.latestReturn);

  const stops: StopView[] = result.schedule.stops.map(({ stop, arrive, depart }, i) => ({ ...stop.draft, order: i, arrive, depart }));
  const ruleStops: RuleRouteStop[] = result.schedule.stops.map(({ stop: { draft: _draft, ...rule } }, i) => ({ ...rule, view: stops[i]! }));

  // A chosen or booked hotel's price, and priced legs, beat the rough estimates (in the Budget and the Estimate).
  const budget = computeBudget(
    stops.map((s) => ({ id: s.id, nights: s.nights, planned: s.planned, ...effectiveStopCosts(s) })),
    trip.travellers ?? 1,
  );
  const homeLegs = draft.homeLegs ?? [];
  const style = options.style ? { ...tripStyle(trip), ...options.style } : undefined;

  const view: RouteView = {
    route: draft.route,
    trip,
    role: draft.role,
    stops,
    homeLegs,
    checks: {
      level: result.level,
      totalNights: result.schedule.totalNights,
      returnDate: result.schedule.returnDate,
      checks: result.checks,
      visa: result.visa,
      events: result.events,
    },
    plannedCostCad: budget.perPerson.activities,
    budget,
    estimate: estimateRoute({ trip, stops, homeLegs }, style),
  };
  return { view, rules: { startDate: trip.startDate, latestReturn: trip.latestReturn ?? null, stops: ruleStops, home } };
}

/** One change to a Route that can be shown as a Preview before the server confirms it. */
export type RouteEdit =
  | { kind: "reorder"; stopIds: string[] }
  | { kind: "addStop"; body: Omit<AddStopBody, "version"> }
  | { kind: "patchStop"; stopId: string; body: Omit<PatchStopBody, "version"> }
  | { kind: "setNights"; nights: { stopId: string; nights: number }[] }
  | { kind: "deleteStop"; stopId: string }
  | { kind: "patchRoute"; body: { name?: string; tags?: string[]; isCurrent?: true } }
  /** Plan an Idea at a Stop; already planned there, nothing changes. */
  | { kind: "plan"; stopId: string; activity: ActivityRef }
  | { kind: "unplan"; stopId: string; activityId: string }
  /** Put a planned Idea on a day of its Stop: absent fields keep their value, null clears them. */
  | { kind: "planDay"; stopId: string; activityId: string; body: PlanBody }
  /** The comfort sliders, local only: changes the Trip's style, so only the Estimate moves. */
  | { kind: "setStyle"; style: Partial<BudgetStyle> };

const STYLE_FIELD = { stay: "styleStay", food: "styleFood", activities: "styleActivities", flight: "styleFlight" } as const;

/** The draft after the edit, or null when the edit can't be previewed (an unknown id, a reorder that drops a Stop). */
function editDraft(view: RouteView, edit: RouteEdit): RouteView | null {
  const ids = view.stops.map((s) => s.id);
  const has = (id: string) => ids.includes(id);
  const stops = (f: (s: StopView) => StopView) => ({ ...view, stops: view.stops.map(f) });
  switch (edit.kind) {
    case "reorder": {
      const given = new Set(edit.stopIds);
      if (given.size !== edit.stopIds.length || given.size !== ids.length || !ids.every((id) => given.has(id))) return null;
      const byId = new Map(view.stops.map((s) => [s.id, s]));
      return { ...view, stops: edit.stopIds.map((id) => byId.get(id)!) };
    }
    case "patchStop":
      if (!has(edit.stopId)) return null;
      return stops((s) => (s.id === edit.stopId ? { ...s, ...defined(edit.body) } : s));
    case "setNights": {
      const given = new Set(edit.nights.map((n) => n.stopId));
      if (given.size !== edit.nights.length || ![...given].every(has)) return null;
      return stops((s) => {
        const n = edit.nights.find((x) => x.stopId === s.id);
        return n ? { ...s, nights: n.nights } : s;
      });
    }
    case "deleteStop":
      if (!has(edit.stopId)) return null;
      return { ...view, stops: view.stops.filter((s) => s.id !== edit.stopId) };
    case "patchRoute":
      return {
        ...view,
        route: {
          ...view.route,
          ...(edit.body.name ? { name: edit.body.name } : {}),
          ...(edit.body.tags ? { tags: edit.body.tags } : {}),
          ...(edit.body.isCurrent ? { isCurrent: true } : {}),
        },
      };
    case "plan":
      if (!has(edit.stopId)) return null;
      return stops((s) =>
        s.id !== edit.stopId || s.planned.some((p) => p.id === edit.activity.id)
          ? s
          : // In title order, as the server lists them.
            { ...s, planned: [...s.planned, edit.activity].sort((a, b) => a.title.localeCompare(b.title)) },
      );
    case "unplan":
      if (!has(edit.stopId)) return null;
      return stops((s) => (s.id === edit.stopId ? { ...s, planned: s.planned.filter((p) => p.id !== edit.activityId) } : s));
    case "planDay":
      if (!view.stops.some((s) => s.id === edit.stopId && s.planned.some((p) => p.id === edit.activityId))) return null;
      return stops((s) =>
        s.id !== edit.stopId ? s : { ...s, planned: s.planned.map((p) => (p.id === edit.activityId ? { ...p, ...defined(edit.body) } : p)) },
      );
    case "setStyle": {
      const trip = { ...view.trip };
      for (const [key, field] of Object.entries(STYLE_FIELD) as [keyof BudgetStyle, (typeof STYLE_FIELD)[keyof BudgetStyle]][]) {
        const level = edit.style[key];
        if (level !== undefined) trip[field] = level;
      }
      return { ...view, trip };
    }
    case "addStop":
      return null; // The new Stop needs its city and id from the server.
  }
}

/** The fields that were given: an absent (undefined) field keeps its value. */
function defined<T extends object>(body: T): Partial<T> {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * The Preview of a Route edit: the Route view as the server will return it. Never throws: an edit it can't
 * preview leaves the Route as it was (worked out again), so a reorder can never drop a Stop.
 */
export function applyEdit(view: RouteView, edit: RouteEdit): RouteView {
  return deriveRoute(editDraft(view, edit) ?? view).view;
}
