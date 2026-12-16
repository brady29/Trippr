import { z } from "zod";

/** One photo or clip on a swipe card. */
export type MediaItem =
  | {
      kind: "image";
      /** A ~960 px wide copy, for the card. */
      url: string;
      width: number | null;
      height: number | null;
      credit: MediaCredit;
    }
  | {
      kind: "video";
      /** A short clip played muted on the card (Wikimedia Commons). */
      url: string;
      poster: string | null;
      credit: MediaCredit;
    }
  | {
      kind: "embed";
      provider: "youtube" | "tiktok" | "instagram";
      /** The platform's own player. */
      embedUrl: string;
      poster: string | null;
      watchUrl: string;
      credit: MediaCredit;
    };

/**
 * A cover photo for a place or a city (docs/mindtrip-features-spec.md, P5). Usually a Wikimedia Commons file, which
 * the web shows at 320, 640 and 1280 px with `srcset`; otherwise one photo at a fixed size (`url`).
 */
export interface Cover {
  /** The Commons file name without "File:", e.g. "Sensoji 2012.jpg". */
  file: string | null;
  /** A photo that is not a Commons file (Flickr through Openverse), shown as it is. */
  url: string | null;
  /** The original's size, when known: the web never asks Commons for a copy wider than this. */
  width: number | null;
  height: number | null;
  credit: MediaCredit;
}

export interface MediaCredit {
  /** "Kakidai", or "Shared by the group" for a clip someone sent. */
  author: string | null;
  /** "CC BY-SA 4.0"; null for a platform embed. */
  licence: string | null;
  licenceUrl: string | null;
  /** Where the file lives (its Commons page, or the post). */
  sourceUrl: string;
  /** "Wikimedia Commons", "TikTok", ... */
  source: string;
}

/** How many of the ideas looked up so far (ones somebody has seen in Gadaboo Taste) have photos or clips. Counts only. */
export interface MediaCoverage {
  lookedUp: number;
  /** With at least one photo or clip. */
  withMedia: number;
  withPhoto: number;
  /** With a clip played by YouTube, TikTok or Instagram. */
  withClip: number;
  /** With at least one photo from Flickr (found through Openverse). */
  withFlickr: number;
}

export interface MediaResponse {
  /** By activity id; an empty list when nothing was found. */
  items: Record<string, MediaItem[]>;
}

export const mediaQuery = z.object({
  ids: z
    .string()
    .transform((s) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))])
    .pipe(z.array(z.string().min(1).max(64)).min(1).max(20)),
});
