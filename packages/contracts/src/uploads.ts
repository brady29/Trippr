/**
 * Files sent from the web to the API (multipart), and the AI budget's answers. The API checks every file again
 * (its first bytes, its size, a PDF's pages); these are here so the web can say no before uploading.
 */

/** What a file really is, from its first bytes. */
export const UPLOAD_KINDS = ["jpeg", "png", "webp", "heic", "gif", "pdf", "webm", "mp4"] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];

export const MB = 1024 * 1024;

export interface UploadRuleView {
  accept: readonly UploadKind[];
  maxFiles: number;
  /** Per file. */
  maxBytes: number;
}

/** Images and PDFs for the trip inbox: 3 files, 10 MB each. */
export const INBOX_UPLOAD: UploadRuleView = { accept: ["jpeg", "png", "webp", "heic", "pdf"], maxFiles: 3, maxBytes: 10 * MB };

/** PDFs longer than this are refused. */
export const MAX_PDF_PAGES = 20;

/** The `accept` attribute for a file input taking these kinds. */
export function acceptAttribute(kinds: readonly UploadKind[]): string {
  const types: Record<UploadKind, string[]> = {
    jpeg: ["image/jpeg"],
    png: ["image/png"],
    webp: ["image/webp"],
    heic: ["image/heic", "image/heif", ".heic", ".heif"],
    gif: ["image/gif"],
    pdf: ["application/pdf"],
    webm: ["audio/webm", "video/webm"],
    mp4: ["audio/mp4", "video/mp4"],
  };
  return kinds.flatMap((k) => types[k]).join(",");
}

/** GET /files/:id: a short-lived address for a stored file. */
export interface FileUrl {
  url: string;
  expiresAt: string;
  contentType: string;
}

/**
 * The AI budget's 429s. `ai_limit`: this person used today's allowance for this kind of call. `ai_busy`: Gadaboo's
 * daily AI budget is nearly or fully spent, so guests (and senders who aren't members) are paused.
 */
export type AiKind = "agent" | "setup" | "read" | "camera";

export interface AiLimitDetails {
  kind: AiKind;
  limit: number;
  /** Seconds until the allowance resets (midnight UTC). */
  retryAfter: number;
}
