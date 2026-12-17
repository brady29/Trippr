import type { ArriveMode } from "@gadaboo/rules";
import { z } from "zod";
import type { GuideView } from "./guide";
import type { Cover } from "./media";
import { isoDate } from "./schemas";

/**
 * Shareable trips (docs/mindtrip-features-spec.md, feature 13): a public, read-only link to a route
 * (GET /shares/:slug) that anyone can open and copy into a trip of their own.
 *
 * The public view is its own allow-listed model, never the members' RouteView: what is not named here is never sent.
 */

/** A share's slug: 10 URL-safe random characters. */
export const SHARE_SLUG = /^[A-Za-z0-9_-]{10}$/;

/** Make the route's public link, or change its settings. Fields left out keep their value (off for a new link). */
export const shareSettingsBody = z
  .object({
    /** Show the group's names as first name and initial ("Ada L."). */
    showNames: z.boolean().optional(),
    /** List the trip in the gallery of popular trips (and let search engines index it). */
    listed: z.boolean().optional(),
  })
  .strict();
export type ShareSettingsBody = z.infer<typeof shareSettingsBody>;

/** Copy a shared trip into a new trip of my own, starting on my date. */
export const copyShareBody = z
  .object({
    startDate: isoDate,
    /** The new trip's name; the shared trip's title when left out. */
    name: z.string().trim().min(1).max(80).optional(),
  })
  .strict();
export type CopyShareBody = z.infer<typeof copyShareBody>;

/** How long a trip in the gallery is: up to a week, one to two weeks, or longer. */
export const GALLERY_LENGTHS = ["short", "medium", "long"] as const;
export type GalleryLength = (typeof GALLERY_LENGTHS)[number];

export const galleryQuery = z.object({
  /** ISO country code: only trips that go there. */
  country: z
    .string()
    .regex(/^[A-Za-z]{2}$/)
    .transform((v) => v.toUpperCase())
    .optional(),
  length: z.enum(GALLERY_LENGTHS).optional(),
  limit: z.coerce.number().int().min(1).max(48).default(24),
});
export type GalleryQuery = z.input<typeof galleryQuery>;

/** The owner's view of a route's public link. */
export interface ShareStatus {
  slug: string;
  /** The page anyone can open: <web>/t/<slug>. */
  url: string;
  showNames: boolean;
  listed: boolean;
  views: number;
  copies: number;
  createdAt: string;
}

/** What GET /routes/:id/share answers: the live link, or none. */
export interface ShareState {
  share: ShareStatus | null;
  /** Only owners make, change and revoke the link. */
  canManage: boolean;
  /** False when sharing is turned off on this server (SHARES=off). */
  enabled: boolean;
}

/** A planned activity on a shared trip: its name, picture and when in the stop. Never what it cost. */
export interface PublicSharePlan {
  title: string;
  /** Day within the stop, 1 = the arrival day. */
  day: number | null;
  startTime: string | null;
  durationMin: number | null;
  cover: Cover | null;
}

export interface PublicShareStop {
  /** 1, 2, 3 in route order. */
  order: number;
  nights: number;
  /** The first night of this stop, counted from the start of the trip (0 = the first night). */
  dayOffset: number;
  arriveMode: ArriveMode;
  city: {
    code: string;
    name: string;
    lat: number;
    lon: number;
    countryIso: string;
    countryName: string;
    cover: Cover | null;
  };
  planned: PublicSharePlan[];
}

/** The rough cost per person, modelled from the cities, nights and travel style: never the group's own prices. */
export interface PublicShareEstimate {
  perPersonCad: number;
  lowCad: number;
  highCad: number;
  /** Getting there from home and back is never in it: everyone flies from somewhere else. */
  includesHomeFlights: false;
}

/** GET /shares/:slug: everything a shared trip's page shows, and nothing else. */
export interface PublicShare {
  slug: string;
  title: string;
  routeName: string;
  /** Days in all: nights + 1. */
  days: number;
  nights: number;
  cityCount: number;
  countries: { iso: string; name: string }[];
  stops: PublicShareStop[];
  estimate: PublicShareEstimate;
  /** The group, as first name and initial, when the owner chose to show them; null otherwise. */
  people: string[] | null;
  listed: boolean;
  copies: number;
  sharedAt: string;
  /** Reviewed public guides for the cities on this route, in route order. Never the members' own trip-only guides. */
  guides?: GuideView[];
}

/** One trip in the gallery at /trips/popular. */
export interface GalleryItem {
  slug: string;
  title: string;
  days: number;
  nights: number;
  cities: string[];
  countries: { iso: string; name: string }[];
  /** The first stop's cover photo. */
  cover: Cover | null;
  /** Copies in the last 90 days, which the gallery is sorted by. */
  recentCopies: number;
  copies: number;
}

export interface GalleryPage {
  items: GalleryItem[];
  /** Every country a listed trip goes to, for the filter. */
  countries: { iso: string; name: string }[];
}

/** POST /shares/:slug/copy: the new trip. */
export interface CopyShareResult {
  tripId: string;
  routeId: string;
}
