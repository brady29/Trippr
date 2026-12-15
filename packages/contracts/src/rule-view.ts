import type { RuleLeg, RuleStop } from "@gadaboo/rules";
import type { RouteView, StopView } from "./dto";

/**
 * Route views as the rules module sees them, shared by the browser (checks,
 * anchors, Next to book) and the API (reminders).
 */

/** A ticket's station or airport, as the rules see it. */
const rulePlace = (hub: { name: string; cityName?: string | null; lat: number; lon: number }) => ({
  name: hub.name,
  cityName: hub.cityName ?? null,
  lat: hub.lat,
  lon: hub.lon,
});

/** The rules module's view of a stop: what checks and anchors need, with the StopView kept alongside. */
export function ruleStops(stops: StopView[]): (RuleStop & { view: StopView })[] {
  return stops.map((s) => ({
    id: s.id,
    nights: s.nights,
    cityName: s.city.name,
    lat: s.city.lat ?? null,
    lon: s.city.lon ?? null,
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
      from: rulePlace(l.from),
      to: rulePlace(l.to),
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

