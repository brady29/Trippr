import type { RuleLeg, RuleStop } from "@trippr/rules";
import type { RouteView, StopView } from "./dto";

/**
 * Route views as the rules module sees them, shared by the browser (checks,
 * anchors, Next to book) and the API (reminders).
 */

/** The rules module's view of a stop: what checks and anchors need, with the StopView kept alongside. */
export function ruleStops(stops: StopView[]): (RuleStop & { view: StopView })[] {
  return stops.map((s) => ({
    id: s.id,
    nights: s.nights,
    cityName: s.city.name,
    countryIso: s.country.iso,
    countryName: s.country.name,
    visaRule: s.country.visaRule ?? null,
    planned: s.planned,
    legs: (s.legs ?? []).map((l) => ({
      id: l.id,
      label: [l.operator, l.number].filter(Boolean).join(" ") || `${l.from.name} → ${l.to.name}`,
      departAt: l.departAt ?? null,
      arriveAt: l.arriveAt ?? null,
      status: l.status,
      freeCancelUntil: l.freeCancelUntil ?? null,
    })),
    stays: (s.stays ?? []).map((st) => ({
      hotelId: st.hotel.id,
      name: st.hotel.name,
      status: st.status,
      arrive: st.arrive ?? null,
      depart: st.depart ?? null,
      freeCancelUntil: st.freeCancelUntil ?? null,
    })),
    view: s,
  }));
}

/** The tickets home, as the rules see them. */
export function ruleHome(view: Pick<RouteView, "homeLegs">): RuleLeg[] {
  return (view.homeLegs ?? []).map((l) => ({
    id: l.id,
    label: [l.operator, l.number].filter(Boolean).join(" ") || `${l.from.name} → ${l.to.name}`,
    departAt: l.departAt ?? null,
    arriveAt: l.arriveAt ?? null,
    status: l.status,
    freeCancelUntil: l.freeCancelUntil ?? null,
  }));
}

