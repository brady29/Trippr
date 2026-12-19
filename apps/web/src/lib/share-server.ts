import type { GalleryLength, GalleryPage, PublicShare } from "@gadaboo/contracts";
import { cache } from "react";
import { API_URL } from "./api";

/** A shared trip as the server pages see it: the page, gone (revoked or deleted), never there, or the API failed. */
export type ShareResult = { kind: "ok"; share: PublicShare } | { kind: "gone" } | { kind: "missing" } | { kind: "error" };

/**
 * Fetch a shared trip for the page at /t/<slug> (feature 13). No sign-in and no cookies: the API's public view is all
 * there is. Cached for one render, so the page and its metadata count one view; `count: false` is for the preview image.
 */
export const fetchShare = cache(async (slug: string, count = true): Promise<ShareResult> => {
  if (!/^[A-Za-z0-9_-]{10}$/.test(slug)) return { kind: "missing" };
  try {
    const res = await fetch(`${API_URL}/shares/${slug}${count ? "" : "?count=0"}`, { cache: "no-store" });
    if (res.status === 410) return { kind: "gone" };
    if (res.status === 404) return { kind: "missing" };
    if (!res.ok) return { kind: "error" };
    return { kind: "ok", share: (await res.json()) as PublicShare };
  } catch {
    return { kind: "error" };
  }
});

/** The gallery of listed trips, filtered; null when the API can't be reached. */
export async function fetchGallery(filter: { country: string | null; length: GalleryLength | null }): Promise<GalleryPage | null> {
  const q = new URLSearchParams();
  if (filter.country) q.set("country", filter.country);
  if (filter.length) q.set("length", filter.length);
  try {
    const res = await fetch(`${API_URL}/shares/popular${q.size ? `?${q}` : ""}`, { next: { revalidate: 60 } });
    return res.ok ? ((await res.json()) as GalleryPage) : null;
  } catch {
    return null;
  }
}

/** The slug of the demo's listed share, or null when sharing is off, it wasn't made, or the API can't be reached. */
export async function fetchDemoShareSlug(): Promise<string | null> {
  try {
    const res = await fetch(`${API_URL}/shares/demo`, { next: { revalidate: 300 } });
    if (!res.ok) return null;
    const { slug } = (await res.json()) as { slug?: unknown };
    return typeof slug === "string" ? slug : null;
  } catch {
    return null;
  }
}
