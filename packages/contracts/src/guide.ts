import { GUIDE_MAX_CHARS } from "@gadaboo/rules";
import { z } from "zod";
import type { MediaItem } from "./media";

/**
 * Guides written by people (spec feature 10): member guides, Wikivoyage's own words, and trips turned into guides.
 *
 * A guide belongs to one trip and one city. `status` is the author's: a draft only they see, or published. `visibility`
 * is who it is for once published: the trip's members, or anyone. A public guide also needs Gadaboo's review before
 * anyone outside the trip sees it (`review`); until then the trip's members see it as a trip guide.
 */
export const GUIDE_STATUSES = ["draft", "published"] as const;
export type GuideStatus = (typeof GUIDE_STATUSES)[number];
export const GUIDE_VISIBILITIES = ["trip", "public"] as const;
export type GuideVisibility = (typeof GUIDE_VISIBILITIES)[number];
export const GUIDE_REVIEWS = ["pending", "approved", "rejected"] as const;
export type GuideReview = (typeof GUIDE_REVIEWS)[number];

const cityCode = z.string().trim().min(2).max(12).regex(/^[A-Za-z0-9_-]+$/);

export const guideBody = z.object({
  title: z.string().trim().min(1).max(120),
  /** Markdown (see @gadaboo/rules guide-markdown); HTML is stripped when stored. */
  bodyMd: z.string().max(GUIDE_MAX_CHARS).default(""),
  cityCode,
  visibility: z.enum(GUIDE_VISIBILITIES).default("trip"),
  status: z.enum(GUIDE_STATUSES).default("draft"),
});
export type GuideBody = z.input<typeof guideBody>;

export const guidePatchBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  bodyMd: z.string().max(GUIDE_MAX_CHARS).optional(),
  cityCode: cityCode.optional(),
  visibility: z.enum(GUIDE_VISIBILITIES).optional(),
  status: z.enum(GUIDE_STATUSES).optional(),
});
export type GuidePatchBody = z.input<typeof guidePatchBody>;

export const guideReportBody = z.object({ reason: z.string().trim().min(1).max(500) });
export type GuideReportBody = z.input<typeof guideReportBody>;

export const guideReviewBody = z.object({
  decision: z.enum(["approve", "reject"]),
  /** Shown to the author when a guide is turned down. */
  note: z.string().trim().max(500).optional(),
});
export type GuideReviewBody = z.input<typeof guideReviewBody>;

export const tripGuidesQuery = z.object({ city: cityCode.optional() });

/** An idea a guide mentions, as its card shows it. */
export interface GuidePlace {
  id: string;
  title: string;
  cityCode: string;
  tags: string[];
  /** The idea's summary when it has one (AI summaries carry their label). */
  summary: string | null;
  summaryLabel: string | null;
  /** Its first photo, when one has been found. */
  photo: Extract<MediaItem, { kind: "image" }> | null;
}

export interface GuideSummary {
  id: string;
  title: string;
  cityCode: string;
  cityName: string;
  status: GuideStatus;
  visibility: GuideVisibility;
  /** Public guides only. */
  review: GuideReview | null;
  /** Why a public guide was turned down; the author's eyes only. */
  reviewNote: string | null;
  /** First name and initial ("Sam L."); `me` when the caller wrote it. */
  author: { name: string; me: boolean };
  /** The trip it was written on; null when the caller isn't on that trip. */
  tripId: string | null;
  /** When the trip ran (first and last day of its current route). */
  tripDates: { start: string; end: string } | null;
  excerpt: string;
  /** Ids of the ideas it mentions. */
  mentions: string[];
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

export interface GuideView extends GuideSummary {
  bodyMd: string;
  places: GuidePlace[];
}

export interface TripGuidesView {
  /** The trip's guides the caller can see, then reviewed public guides from other trips for the route's cities. */
  guides: GuideSummary[];
  canWrite: boolean;
  /** "Write it up": offered once the trip's last day has passed. */
  writeUp: { available: boolean; returnDate: string | null };
}

export interface WriteUpResult {
  /** One draft per city that had something to say. */
  guides: GuideView[];
  /** Whether Gemini ordered them; false means they are listed as they were planned. */
  ordered: boolean;
  /** Cities left out: nothing planned, liked or commented on there, or the caller already has a guide for it. */
  skipped: { cityCode: string; cityName: string; reason: "empty" | "written" }[];
}

export interface AdminGuideItem extends GuideView {
  tripName: string | null;
  reports: { reason: string; at: string; by: string }[];
}

export interface AdminGuidesView {
  /** Public guides waiting for review, oldest first. */
  pending: AdminGuideItem[];
  /** Guides someone reported, most reported first. */
  reported: AdminGuideItem[];
}

// --- Wikivoyage, in its own words ------------------------------------------------------------------------------

/** The sections shown, in order. */
export const WIKIVOYAGE_SECTION_KEYS = ["see", "eat", "get_around"] as const;
export type WikivoyageSectionKey = (typeof WIKIVOYAGE_SECTION_KEYS)[number];

export const wikivoyageBlockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("heading"), text: z.string() }),
  z.object({ kind: z.literal("text"), text: z.string() }),
  /** A listing or a bullet: its name (listings) and its text, as written. */
  z.object({ kind: z.literal("item"), name: z.string().nullable(), text: z.string() }),
]);
export type WikivoyageBlock = z.infer<typeof wikivoyageBlockSchema>;

export const wikivoyageSectionSchema = z.object({
  key: z.enum(WIKIVOYAGE_SECTION_KEYS),
  title: z.string(),
  blocks: z.array(wikivoyageBlockSchema),
  /** More of the section is on Wikivoyage than was kept. */
  truncated: z.boolean(),
});

/**
 * seed/wikivoyage-sections.json, written by the pipeline (`gadaboo-data wikivoyage-sections`). The text is
 * Wikivoyage's, CC BY-SA 4.0, kept as written.
 */
export const wikivoyageSectionsFileSchema = z.object({
  source: z.literal("wikivoyage"),
  licence: z.string(),
  licence_url: z.string().url(),
  dump_date: z.string(),
  generated_at: z.string(),
  cities: z.record(
    z.string(),
    z.object({
      article: z.string(),
      url: z.string().url(),
      revision: z.string().nullable(),
      sections: z.array(wikivoyageSectionSchema),
    }),
  ),
});
export type WikivoyageSectionsFile = z.infer<typeof wikivoyageSectionsFileSchema>;

export interface WikivoyageCity {
  cityCode: string;
  article: string;
  /** The article on Wikivoyage. */
  url: string;
  licence: string;
  licenceUrl: string;
  /** When the article was last edited, as of the dump. */
  revision: string | null;
  sections: z.infer<typeof wikivoyageSectionSchema>[];
}
