import type { Cover, MediaItem, RouteView } from "@gadaboo/contracts";
import { commonsFileFromUrl, commonsSrcSet, commonsThumbUrl, coverWidths } from "@gadaboo/rules";

/**
 * Cover photos as the pages show them (components/photo.tsx): a Commons file at 320, 640 and 1280 px through
 * `srcset`, or one photo as it is. Pure, so it can be tested without a browser.
 */

/** The width a card asks for when the browser can't choose, and the one "Save for offline" keeps. */
export const DEFAULT_WIDTH = 640;

export interface PhotoSources {
  src: string;
  srcSet?: string;
}

/** What an <img> needs for a cover; null when there is nothing a browser can show. */
export function photoSources(cover: Cover | null | undefined): PhotoSources | null {
  if (!cover) return null;
  if (cover.file) {
    const widths = coverWidths(cover.width);
    const src = commonsThumbUrl(cover.file, widths.includes(DEFAULT_WIDTH) ? DEFAULT_WIDTH : widths.at(-1)!);
    if (src) return { src, srcSet: commonsSrcSet(cover.file, cover.width) };
  }
  return cover.url ? { src: cover.url } : null;
}

/** The 640 px copy of a cover (what is kept for offline use); null when it has none. */
export function offlineUrl(cover: Cover | null | undefined): string | null {
  return photoSources(cover)?.src ?? null;
}

/** The first photo the media lookup found for an idea, as a cover. Commons photos keep their file so they scale. */
export function coverFromMedia(items: MediaItem[] | null | undefined): Cover | null {
  const photo = items?.find((i): i is Extract<MediaItem, { kind: "image" }> => i.kind === "image");
  if (!photo) return null;
  const file = commonsFileFromUrl(photo.url);
  // A Commons copy's own size is not the original's: leave the width open so all three sizes may be asked for.
  return { file, url: file ? null : photo.url, width: file ? null : photo.width, height: file ? null : photo.height, credit: photo.credit };
}

/** The cover as a swipe-card item, so the Taste feed's credit line can show it. */
export function coverAsMedia(cover: Cover, src: string): MediaItem {
  return { kind: "image", url: src, width: cover.width, height: cover.height, credit: cover.credit };
}

/** The 640 px covers of a route's stops and planned places, once each, for "Save for offline". */
export function routeCoverUrls(route: Pick<RouteView, "stops">): string[] {
  const urls = new Set<string>();
  for (const stop of route.stops) {
    const city = offlineUrl(stop.city.cover);
    if (city) urls.add(city);
    for (const a of stop.planned) {
      const url = offlineUrl(a.cover);
      if (url) urls.add(url);
    }
  }
  return [...urls];
}

/** The route's city covers in order, one per city, for the trip home's strip. */
export function routeCityCovers(route: Pick<RouteView, "stops"> | null | undefined): { code: string; name: string; cover: Cover }[] {
  const seen = new Set<string>();
  const out: { code: string; name: string; cover: Cover }[] = [];
  for (const stop of route?.stops ?? []) {
    if (!stop.city.cover || seen.has(stop.city.code)) continue;
    seen.add(stop.city.code);
    out.push({ code: stop.city.code, name: stop.city.name, cover: stop.city.cover });
  }
  return out;
}

/** The library's view: a photo grid by default on a phone, the list elsewhere, unless the person picked one. */
export function defaultLibraryView(saved: string | null | undefined, narrow: boolean): "grid" | "list" {
  if (saved === "grid" || saved === "list") return saved;
  return narrow ? "grid" : "list";
}
