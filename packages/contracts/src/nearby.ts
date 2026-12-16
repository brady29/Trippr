import { z } from "zod";
import type { LibraryActivity } from "./dto";

/**
 * "Near you now" on the Today page (docs/mindtrip-features-spec.md, Feature 11): GET /trips/:id/nearby?lat=&lon=&at=.
 * The browser rounds the location to 3 decimals (about 100 m) before sending it. The API rounds it again, never
 * stores or logs it, and drops the query string from its request log for this route.
 */

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export const nearbyQuery = z.object({
  lat: z.coerce.number().min(-90).max(90).transform(round3),
  lon: z.coerce.number().min(-180).max(180).transform(round3),
  /** Local date and time where you are, "2027-04-06T12:30". Defaults to the server's clock in UTC. */
  at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, "Use a local time like 2027-04-06T12:30")
    .optional(),
});
export type NearbyParams = z.output<typeof nearbyQuery>;

/** Walking directions in a maps app; your location is never in the link. */
export interface NearbyGoLink {
  kind: "google-maps" | "apple-maps" | "amap";
  label: string;
  url: string;
}

export interface NearbyPlace {
  /** The same card the Activities page shows (photo, votes, tags, plans). */
  activity: LibraryActivity;
  /** Straight-line distance, rounded to 10 m. */
  distanceM: number;
  /** On foot at 4.5 km/h, plus 20% for the streets. */
  walkMin: number;
  /** Why it's suggested: "You voted it up · open until 11 pm". */
  why: string;
  /** Already in the trip: an idea the group added, planned, or voted up. */
  onList: boolean;
  /** From its opening hours or fixed dates; "unknown" when they don't say. */
  open: "open" | "closed" | "unknown";
  /** First the one for this country (Amap in mainland China, else Google Maps), then Apple Maps. */
  go: NearbyGoLink[];
}

export interface NearbyResponse {
  places: NearbyPlace[];
  /** How far it looked: 1.5 km, or 5 km when fewer than 3 places were that close. */
  radiusKm: number;
  /** Rain in the next 2 hours (Open-Meteo); null when the forecast is off or didn't answer. */
  rainSoon: boolean | null;
  /** The local time the ranking used, "2027-04-06T12:30". */
  at: string;
}
