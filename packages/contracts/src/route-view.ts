import {
  computeBudget,
  effectiveStopCosts,
  estimateRoute,
  perPersonNightly,
  runChecks,
  tripStyle,
  type BudgetStyle,
  type RuleLeg,
  type RulePlace,
  type RuleStop,
} from "@gadaboo/rules";
import type { ActivityRef, City, RouteView, StopView } from "./dto";
import type { CreateLegBody, Hub, Leg, StayStatus, StopStay } from "./explorer";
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

/**
 * A ticket as a Route edit carries it: what the request sends, with the whole Hub at each end (the request names
 * a Hub by kind and id; the Preview needs its name and city for the Leg label and the Checks).
 */
export type LegEditBody = Omit<CreateLegBody, "version" | "from" | "to"> & { from: Hub; to: Hub };

/**
 * One change to a Route that can be shown as a Preview before the server confirms it. An edit carries what the
 * request needs and what the Preview needs (a Hub, a hotel, a city), so the browser never has to wait to show it.
 */
export type RouteEdit =
  | { kind: "reorder"; stopIds: string[] }
  /**
   * `city` is the city as the search found it. With it the new Stop shows at once, under a pending id; without it
   * there is nothing to show until the server answers.
   */
  | { kind: "addStop"; body: Omit<AddStopBody, "version">; city?: City }
  | { kind: "patchStop"; stopId: string; body: Omit<PatchStopBody, "version"> }
  | { kind: "setNights"; nights: { stopId: string; nights: number }[] }
  | { kind: "deleteStop"; stopId: string }
  | { kind: "patchRoute"; body: { name?: string; tags?: string[]; isCurrent?: true } }
  /** A Leg arriving at a Stop: last in the chain unless `body.seq` puts it earlier. */
  | { kind: "addLeg"; stopId: string; body: LegEditBody }
  /** A Leg home, after the Route's other Legs home. */
  | { kind: "addHomeLeg"; body: LegEditBody }
  /** Change a Leg, arriving at a Stop or going home: absent fields keep their value, null clears them. */
  | { kind: "patchLeg"; legId: string; body: Partial<LegEditBody> }
  | { kind: "deleteLeg"; legId: string }
  /**
   * Shortlist, choose or book a hotel at a Stop. `dates` are the nights a booking was made for; left out, a new
   * booking takes the Stop's dates and one already booked keeps its own.
   */
  | {
      kind: "setStay";
      stopId: string;
      hotel: StopStay["hotel"];
      status: StayStatus;
      rooms?: number | null;
      dates?: { arrive: string; depart: string };
      freeCancelUntil?: string | null;
    }
  | { kind: "removeStay"; stopId: string; hotelId: string }
  /**
   * Plan an Idea at a Stop, on a day when `body` names one. Already planned there, only what `body` gives changes.
   */
  | { kind: "plan"; stopId: string; activity: ActivityRef; body?: PlanBody }
  | { kind: "unplan"; stopId: string; activityId: string }
  /** Put a planned Idea on a day of its Stop: absent fields keep their value, null clears them. */
  | { kind: "planDay"; stopId: string; activityId: string; body: PlanBody }
  /** The comfort sliders, local only: changes the Trip's style, so only the Estimate moves. */
  | { kind: "setStyle"; style: Partial<BudgetStyle> };

/**
 * A Stop or Leg in a Preview that the server has not named yet goes by a pending id. Nothing can be sent about a
 * pending id: the browser swaps in the real one once the server has answered.
 */
const PENDING = "pending-";
export const isPendingId = (id: string): boolean => id.startsWith(PENDING);

/** A pending id no Stop or Leg of the view has. */
function pendingId(view: RouteView, what: "stop" | "leg"): string {
  const taken = new Set([...view.stops.flatMap((s) => [s.id, ...s.legs.map((l) => l.id)]), ...view.homeLegs.map((l) => l.id)]);
  for (let n = 1; ; n++) {
    const id = `${PENDING}${what}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** How a Stop is reached, going by its last Leg. A Stop only knows these modes; a maglev counts as a train. */
export const arriveModeFor = (mode: string): StopView["arriveMode"] =>
  (["flight", "hsr", "train", "road", "boat"].includes(mode) ? mode : "train") as StopView["arriveMode"];

const bySeq = (legs: Leg[]): Leg[] => [...legs].sort((a, b) => a.seq - b.seq);
const lastSeq = (legs: readonly Leg[]): number => legs.reduce((m, l) => Math.max(m, l.seq), -1);

/**
 * A new Leg as the server will store it. Its booking reference and seat are never part of a Route view. The day
 * the server stamps it with (`asOf`) is left out: a Preview has no clock.
 */
function newLeg(id: string, seq: number, body: LegEditBody): Leg {
  return {
    id,
    seq,
    mode: body.mode,
    from: body.from,
    to: body.to,
    operator: body.operator ?? null,
    number: body.number ?? null,
    departAt: body.departAt ?? null,
    arriveAt: body.arriveAt ?? null,
    durationMin: body.durationMin ?? null,
    priceCad: body.priceCad ?? null,
    status: body.status ?? "idea",
    freeCancelUntil: body.freeCancelUntil ?? null,
    source: "added by a traveller",
    priceAsOf: null,
    priceSource: null,
  };
}

/** A Leg after a change: the mode, status and position change only when given; the rest clear when given null. */
function patchedLeg(leg: Leg, body: Partial<LegEditBody>, atStop: boolean): Leg {
  const next: Leg = { ...leg };
  if (body.mode != null) next.mode = body.mode;
  if (body.status != null) next.status = body.status;
  if (body.seq != null) next.seq = body.seq;
  if (body.from) next.from = body.from;
  if (body.to) next.to = body.to;
  for (const key of ["operator", "number", "departAt", "arriveAt", "durationMin", "freeCancelUntil"] as const) {
    if (body[key] !== undefined) (next as unknown as Record<string, unknown>)[key] = body[key] ?? null;
  }
  if (body.priceCad !== undefined) {
    // A price a person changes is theirs: it no longer says which fare snapshot it came from.
    if (atStop && (body.priceCad ?? -1) !== (leg.priceCad ?? -1)) Object.assign(next, { priceAsOf: null, priceSource: null });
    next.priceCad = body.priceCad ?? null;
  }
  return next;
}

const STYLE_FIELD = { stay: "styleStay", food: "styleFood", activities: "styleActivities", flight: "styleFlight" } as const;

/**
 * The draft after the edit, as the server would leave it, or null when the edit can't be previewed (an unknown id,
 * a reorder that drops a Stop, a booking that ends before it starts).
 */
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
    case "plan": {
      if (!has(edit.stopId)) return null;
      const when = defined(edit.body ?? {});
      return stops((s) => {
        if (s.id !== edit.stopId) return s;
        if (s.planned.some((p) => p.id === edit.activity.id)) {
          return { ...s, planned: s.planned.map((p) => (p.id === edit.activity.id ? { ...p, ...when } : p)) };
        }
        // On no day and at no time unless one is given, and in title order, as the server lists them.
        const added = { day: null, startTime: null, durationMin: null, ...edit.activity, ...when };
        return { ...s, planned: [...s.planned, added].sort((a, b) => a.title.localeCompare(b.title)) };
      });
    }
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
    case "addStop": {
      const { body, city } = edit;
      if (!city || city.code !== body.cityCode) return null; // Nothing to show until the server answers.
      const also = body.alsoNights ?? [];
      if (!also.every((n) => has(n.stopId))) return null;
      // The country as another Stop there carries it. A country new to the Route comes without its visa rule and
      // colour, which only the server has: the dates, Budget and Estimate are right at once, and its visa Check
      // arrives with the server's answer.
      const country = view.stops.find((s) => s.country.iso === city.countryIso)?.country ?? {
        iso: city.countryIso,
        name: city.countryName,
        visaRule: null,
        color: null,
      };
      const added = {
        id: pendingId(view, "stop"),
        nights: body.nights ?? 2,
        arriveMode: body.arriveMode ?? "flight",
        arriveNote: null,
        notes: null,
        stayCadPerNight: null,
        arriveCostCad: null,
        city,
        country,
        planned: [],
        legs: [],
        stays: [],
      } as StopDraft as StopView;
      const at = Math.min(body.position ?? view.stops.length, view.stops.length);
      // The trade that keeps a booked date in place goes in with the Stop.
      const rest = view.stops.map((s) => {
        const n = also.find((x) => x.stopId === s.id);
        return n ? { ...s, nights: n.nights } : s;
      });
      return { ...view, stops: [...rest.slice(0, at), added, ...rest.slice(at)] };
    }
    case "addLeg": {
      const stop = view.stops.find((s) => s.id === edit.stopId);
      if (!stop) return null;
      const max = lastSeq(stop.legs);
      const seq = edit.body.seq ?? max + 1;
      const leg = newLeg(pendingId(view, "leg"), seq, edit.body);
      // The last Leg in the chain says how the Stop is reached; one put earlier moves the later ones along.
      const next: StopView =
        seq > max
          ? { ...stop, arriveMode: arriveModeFor(leg.mode), legs: [...stop.legs, leg] }
          : { ...stop, legs: bySeq([...stop.legs.map((l) => (l.seq >= seq ? { ...l, seq: l.seq + 1 } : l)), leg]) };
      return stops((s) => (s.id === stop.id ? next : s));
    }
    case "addHomeLeg":
      return { ...view, homeLegs: [...view.homeLegs, newLeg(pendingId(view, "leg"), lastSeq(view.homeLegs) + 1, edit.body)] };
    case "patchLeg": {
      if (view.homeLegs.some((l) => l.id === edit.legId)) {
        return { ...view, homeLegs: bySeq(view.homeLegs.map((l) => (l.id === edit.legId ? patchedLeg(l, edit.body, false) : l))) };
      }
      const stop = view.stops.find((s) => s.legs.some((l) => l.id === edit.legId));
      if (!stop) return null;
      const leg = stop.legs.find((l) => l.id === edit.legId)!;
      const max = lastSeq(stop.legs);
      const changed = patchedLeg(leg, edit.body, true);
      const becomesLast = edit.body.seq != null ? edit.body.seq >= max : leg.seq === max;
      return stops((s) =>
        s.id !== stop.id
          ? s
          : {
              ...s,
              ...(becomesLast ? { arriveMode: arriveModeFor(changed.mode) } : {}),
              legs: bySeq(s.legs.map((l) => (l.id === edit.legId ? changed : l))),
            },
      );
    }
    case "deleteLeg": {
      if (view.homeLegs.some((l) => l.id === edit.legId)) return { ...view, homeLegs: view.homeLegs.filter((l) => l.id !== edit.legId) };
      const stop = view.stops.find((s) => s.legs.some((l) => l.id === edit.legId));
      if (!stop) return null;
      const legs = stop.legs.filter((l) => l.id !== edit.legId);
      const last = legs.at(-1);
      // With no Leg left, the Stop keeps the way of arriving it had.
      return stops((s) => (s.id === stop.id ? { ...s, ...(last ? { arriveMode: arriveModeFor(last.mode) } : {}), legs } : s));
    }
    case "setStay": {
      const stop = view.stops.find((s) => s.id === edit.stopId);
      if (!stop) return null;
      const h = edit.hotel;
      const booked = edit.status === "booked";
      // A booking remembers the dates it was made for: the ones given, else the ones it already had, else the Stop's.
      const existing = stop.stays.find((s) => s.hotel.id === h.id && s.status === "booked");
      const arrive = edit.dates?.arrive ?? existing?.arrive ?? stop.arrive;
      const depart = edit.dates?.depart ?? existing?.depart ?? stop.depart;
      if (booked && arrive >= depart) return null;
      const stay: StopStay = {
        status: edit.status,
        rooms: edit.rooms ?? null,
        hotel: {
          id: h.id,
          name: h.name,
          url: h.url,
          priceCadPerNight: h.priceCadPerNight,
          priceBasis: h.priceBasis,
          sleeps: h.sleeps,
          areaId: h.areaId,
          areaName: h.areaName,
          lat: h.lat,
          lon: h.lon,
        },
        perPersonCadPerNight: perPersonNightly(h.priceCadPerNight, h.priceBasis, h.sleeps),
        ...(booked
          ? { arrive, depart, freeCancelUntil: edit.freeCancelUntil !== undefined ? (edit.freeCancelUntil ?? null) : (existing?.freeCancelUntil ?? null) }
          : {}),
      };
      // At most one chosen or booked hotel per Stop: the others go back to the shortlist, without their dates.
      const others = stop.stays
        .filter((s) => s.hotel.id !== h.id)
        .map((s): StopStay => {
          if (edit.status === "shortlist" || s.status === "shortlist") return s;
          const { arrive: _arrive, depart: _depart, freeCancelUntil: _free, ...kept } = s;
          return { ...kept, status: "shortlist" };
        });
      const at = stop.stays.findIndex((s) => s.hotel.id === h.id);
      const stays = at < 0 ? [...others, stay] : [...others.slice(0, at), stay, ...others.slice(at)];
      return stops((s) => (s.id === stop.id ? { ...s, stays } : s));
    }
    case "removeStay":
      if (!view.stops.some((s) => s.id === edit.stopId && s.stays.some((st) => st.hotel.id === edit.hotelId))) return null;
      return stops((s) => (s.id === edit.stopId ? { ...s, stays: s.stays.filter((st) => st.hotel.id !== edit.hotelId) } : s));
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
