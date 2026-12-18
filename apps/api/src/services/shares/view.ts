import type { Cover, PublicShare, PublicShareStop } from "@gadaboo/contracts";
import { estimateRoute } from "@gadaboo/rules";
import { demoName } from "../../demo";
import type { StoredRoute } from "../../repositories";
import type { StoredShare } from "../../repositories/shares";

/**
 * The public page of a shared route (feature 13), built field by field from the stored route.
 *
 * This is deliberately not the members' RouteView with things taken out: every field below is named on purpose, so
 * anything added to routes later stays private until someone adds it here. Never sent: ids, tickets and booking
 * references, hotels and stays, prices paid or entered (activity costs, stay and travel amounts), notes, the home
 * city, dates, expenses, the inbox, chat, votes, comments and emails. The test in apps/api/test/shares.test.ts
 * checks every key against this list.
 */
export function buildPublicShare(stored: StoredRoute, share: StoredShare, memberNames: string[]): PublicShare {
  let offset = 0;
  const stops: PublicShareStop[] = stored.stops.map((s, i) => {
    const stop: PublicShareStop = {
      order: i + 1,
      nights: s.nights,
      dayOffset: offset,
      arriveMode: s.arriveMode,
      city: {
        code: s.city.code,
        name: s.city.name,
        lat: s.city.lat,
        lon: s.city.lon,
        countryIso: s.country.iso,
        countryName: s.country.name,
        cover: publicCover(s.city.cover),
      },
      planned: [...s.planned]
        .sort((a, b) => (a.day ?? 99) - (b.day ?? 99) || (a.startTime ?? "99").localeCompare(b.startTime ?? "99") || a.title.localeCompare(b.title))
        .map((p) => ({
          title: p.title,
          day: p.day ?? null,
          startTime: p.startTime ?? null,
          durationMin: p.durationMin ?? null,
          cover: publicCover(p.cover),
        })),
    };
    offset += s.nights;
    return stop;
  });

  const countries = new Map<string, string>();
  for (const s of stops) countries.set(s.city.countryIso, s.city.countryName);
  const nights = stops.reduce((n, s) => n + s.nights, 0);

  return {
    slug: share.slug,
    title: stored.trip.name,
    routeName: stored.route.name,
    days: stops.length ? nights + 1 : 0,
    nights,
    cityCount: new Set(stops.map((s) => s.city.code)).size,
    countries: [...countries].map(([iso, name]) => ({ iso, name })),
    stops,
    estimate: publicEstimate(stored),
    people: share.showNames ? memberNames.map(demoName) : null,
    listed: share.listed,
    copies: share.copies,
    sharedAt: share.createdAt,
  };
}

/** A cover photo with only the fields a photo and its credit need. */
function publicCover(cover: Cover | null | undefined): Cover | null {
  if (!cover) return null;
  return {
    file: cover.file,
    url: cover.url,
    width: cover.width,
    height: cover.height,
    credit: {
      author: cover.credit.author,
      licence: cover.credit.licence,
      licenceUrl: cover.credit.licenceUrl,
      sourceUrl: cover.credit.sourceUrl,
      source: cover.credit.source,
    },
  };
}

/**
 * The rough cost per person from the model alone: cities, nights, arrive modes and the trip's travel style. The
 * group's tickets, hotels, entered amounts and home city never go in, so nothing they paid can be worked back out.
 * It is also what a copy starts with, since a copy has no bookings and its own home.
 */
function publicEstimate(stored: StoredRoute): PublicShare["estimate"] {
  const estimate = estimateRoute(
    {
      trip: {
        travellers: stored.trip.travellers ?? 1,
        styleStay: stored.trip.styleStay ?? null,
        styleFood: stored.trip.styleFood ?? null,
        styleActivities: stored.trip.styleActivities ?? null,
        styleFlight: stored.trip.styleFlight ?? null,
        shape: stored.trip.shape ?? null,
        homeLat: null,
        homeLon: null,
      },
      stops: stored.stops.map((s) => ({
        id: s.id,
        nights: s.nights,
        arriveMode: s.arriveMode,
        city: { code: s.city.code, countryIso: s.country.iso, lat: s.city.lat, lon: s.city.lon },
        stayCadPerNight: null,
        arriveCostCad: null,
        stays: [],
        legs: [],
        planned: [],
      })),
      homeLegs: [],
    },
    null,
    null,
  );
  return {
    perPersonCad: Math.round(estimate.perPerson.total),
    lowCad: Math.round(estimate.low),
    highCad: Math.round(estimate.high),
    includesHomeFlights: false,
  };
}
