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
