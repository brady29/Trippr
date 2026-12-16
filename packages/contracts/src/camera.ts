import { z } from "zod";
import { MB, type UploadRuleView } from "./uploads";

/**
 * The camera (spec feature 8): a photo of a menu, sign or label to translate, or of a building, dish or view to say
 * what it is. POST /camera takes one image as multipart/form-data with the fields below. Photos are never kept.
 */

export const CAMERA_MODES = ["translate", "whats_this"] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

/** One photo, 10 MB at most (the web shrinks it to 2048 px first). */
export const CAMERA_UPLOAD: UploadRuleView = { accept: ["jpeg", "png", "webp", "heic"], maxFiles: 1, maxBytes: 10 * MB };

/** The form fields that go with the photo. */
export const cameraFields = z.object({
  mode: z.enum(CAMERA_MODES).default("translate"),
  /** What to translate into, as a language tag ("en", "fr-CA"). English when not given. */
  to: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/, "A language tag like en or fr-CA")
    .max(35)
    .optional(),
  /** Anything the member wants to ask about the photo ("is this spicy?"). */
  question: z.string().trim().max(500).optional(),
  /** Where the photo was taken, roughly ("Chengdu, China"), to help What's this. Never coordinates. */
  place: z.string().trim().max(120).optional(),
});
export type CameraFields = z.infer<typeof cameraFields>;

export interface CameraFlag {
  kind: "allergy" | "diet";
  /** "Contains pork", "May contain peanuts", "Spicy". */
  text: string;
  /** "Check with staff. Translation can be wrong." on every allergy flag; null on diet flags. */
  warning: string | null;
}

export interface CameraItem {
  /** As written on the photo. */
  original: string;
  translated: string;
  /** One line on what it is ("spicy, numbing Sichuan pepper"); empty when there's nothing to add. */
  note: string;
  /** A dish or drink on a menu, which can be added to the trip; other text (a sign, a heading) is false. */
  dish: boolean;
  /** Clashes with the member's diet and allergies. Empty also when nothing was spotted: never a sign it's safe. */
  flags: CameraFlag[];
}

export interface CameraTranslation {
  mode: "translate";
  /** The language on the photo, in English ("Chinese (Simplified)"). */
  language: string;
  items: CameraItem[];
  /** Whether flags were checked against the member's diet and allergies (they need a taste profile with them). */
  checkedDiet: boolean;
}

export interface CameraSource {
  url: string;
  title: string | null;
}

export interface CameraIdentification {
  mode: "whats_this";
  /** What it is, short ("Leshan Giant Buddha"). Null when it couldn't be told. */
  name: string | null;
  /** A few plain sentences about it. */
  summary: string;
  kind: "place" | "dish" | "thing" | "unknown";
  /** The page it came from, found with Google Search. Null when there was none to show. */
  source: CameraSource | null;
}

export type CameraResult = CameraTranslation | CameraIdentification;
