import multipart from "@fastify/multipart";
import { MAX_PDF_PAGES, MB, type UploadKind, type UploadRuleView } from "@gadaboo/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError } from "../../errors";
import { declaredMatches, isAudio, MIME, pdfPageCount, sniff } from "./sniff";

/**
 * Files from the web, as multipart/form-data. The API's body limit (64 KB) stays for everything else: multipart is
 * only understood inside `multipartScope`, and each route reads its files with `readUploads` and its own rule.
 */

export interface UploadRule extends UploadRuleView {
  /** A tighter size for some kinds (the agent's audio clip is 1 MB). */
  maxBytesByKind?: Partial<Record<UploadKind, number>>;
  /** All files together. */
  maxTotalBytes?: number;
  /** PDFs longer than this are refused (default MAX_PDF_PAGES). */
  maxPdfPages?: number;
  /** Text fields the route reads; anything else is ignored. Each up to `maxFieldChars`. */
  fields?: readonly string[];
  maxFieldChars?: number;
}

/** The routes in docs/mindtrip-features-spec.md ("P1 Uploads"). Only the inbox's is used so far. */
export const UPLOAD_RULES = {
  /** POST /trips/:id/inbox/upload. Gemini takes about 20 MB per request once encoded, hence the total. */
  inbox: { accept: ["jpeg", "png", "webp", "heic", "pdf"], maxFiles: 3, maxBytes: 10 * MB, maxTotalBytes: 15 * MB, fields: ["text"], maxFieldChars: 20_000 },
  /** POST /seed: start a trip from a file (guests allowed). */
  seed: { accept: ["jpeg", "png", "webp", "heic", "pdf"], maxFiles: 1, maxBytes: 10 * MB, fields: ["text", "url"], maxFieldChars: 4_000 },
  /** POST /trips/:id/assistant, multipart: one photo or one voice clip with the message. */
  assistant: {
    accept: ["jpeg", "png", "webp", "heic", "webm", "mp4"],
    maxFiles: 1,
    maxBytes: 10 * MB,
    maxBytesByKind: { webm: 1 * MB, mp4: 1 * MB },
    fields: ["message"],
    maxFieldChars: 4_000,
  },
  /** POST /trips/:id/chat, multipart: up to 4 photos. */
  chat: { accept: ["jpeg", "png", "webp", "heic"], maxFiles: 4, maxBytes: 10 * MB, fields: ["text", "refs"], maxFieldChars: 4_000 },
  /** POST /trips/:id/chat/transcribe: one voice clip (30 seconds), written out to check before sending. */
  chatVoice: { accept: ["webm", "mp4"], maxFiles: 1, maxBytes: 1 * MB },
  /** POST /camera: one photo of a menu or sign. */
  camera: { accept: ["jpeg", "png", "webp", "heic"], maxFiles: 1, maxBytes: 10 * MB, fields: ["mode", "to", "question", "place"], maxFieldChars: 1_000 },
} as const satisfies Record<string, UploadRule>;

export interface UploadedFile {
  /** The form field it came in. */
  field: string;
  filename: string;
  kind: UploadKind;
  /** What the bytes are (not what the browser said). */
  mimeType: string;
  bytes: Buffer;
  /** For PDFs. */
  pages: number | null;
}

export interface Uploads {
  files: UploadedFile[];
  fields: Record<string, string>;
}

const rejected = (status: number, message: string) => new AppError(status, "file_rejected", message);

const NAMES: Record<UploadKind, string> = {
  jpeg: "JPEG",
  png: "PNG",
  webp: "WebP",
  heic: "HEIC",
  gif: "GIF",
  pdf: "PDF",
  webm: "WebM audio",
  mp4: "MP4 audio",
};
const megabytes = (bytes: number) => `${Math.round((bytes / MB) * 10) / 10} MB`;
const list = (kinds: readonly UploadKind[]) => {
  const names = [...new Set(kinds.map((k) => NAMES[k]))];
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : (names[0] ?? "");
};

/**
 * Checks one file against a rule: what its bytes are, that the declared type agrees, its size and (for PDFs) its
 * pages. Throws a 413 or 415 with a short message the web can show.
 */
export function checkFile(input: { filename: string; declared: string | null; bytes: Buffer; field?: string }, rule: UploadRule): UploadedFile {
  const { filename, declared, bytes } = input;
  if (!bytes.length) throw rejected(400, `${filename || "That file"} is empty.`);
  const kind = sniff(bytes);
  if (!kind || !rule.accept.includes(kind)) throw rejected(415, `${filename || "That file"} isn't a file Gadaboo can read here. Send a ${list(rule.accept)}.`);
  if (!declaredMatches(declared, kind)) throw rejected(415, `${filename || "That file"} isn't what its type says it is.`);
  const max = rule.maxBytesByKind?.[kind] ?? rule.maxBytes;
  if (bytes.length > max) throw rejected(413, `${filename || "That file"} is too big. ${isAudio(kind) ? "Clips" : "Files"} can be up to ${megabytes(max)}.`);
  let pages: number | null = null;
  if (kind === "pdf") {
    pages = pdfPageCount(bytes);
    const maxPages = rule.maxPdfPages ?? MAX_PDF_PAGES;
    if (pages === 0) throw rejected(415, `${filename || "That PDF"} couldn't be opened.`);
    if (pages > maxPages) throw rejected(413, `${filename || "That PDF"} has ${pages} pages. PDFs can have up to ${maxPages}.`);
  }
  return { field: input.field ?? "file", filename: filename.slice(0, 200), kind, mimeType: MIME[kind], bytes, pages };
}

/** Reads a multipart request's files and fields under `rule`. Only works on routes inside `multipartScope`. */
export async function readUploads(req: FastifyRequest, rule: UploadRule): Promise<Uploads> {
  if (typeof req.isMultipart !== "function" || !req.isMultipart()) throw rejected(415, "Send the files as a form upload.");
  const files: UploadedFile[] = [];
  const fields: Record<string, string> = {};
  let total = 0;
  const maxFile = Math.max(rule.maxBytes, ...Object.values(rule.maxBytesByKind ?? {}).map(Number));
  try {
    const parts = req.parts({
      limits: { files: rule.maxFiles, fileSize: maxFile, fields: Math.max(1, (rule.fields?.length ?? 0) + 4), fieldSize: (rule.maxFieldChars ?? 4_000) * 4, parts: rule.maxFiles + 10 },
    });
    for await (const part of parts) {
      if (part.type === "file") {
        const bytes = await part.toBuffer();
        const file = checkFile({ filename: part.filename ?? "", declared: part.mimetype, bytes, field: part.fieldname }, rule);
        total += bytes.length;
        if (rule.maxTotalBytes && total > rule.maxTotalBytes) throw rejected(413, `Those files are too big together. Send up to ${megabytes(rule.maxTotalBytes)} at a time.`);
        files.push(file);
      } else if (rule.fields?.includes(part.fieldname) && typeof part.value === "string") {
        fields[part.fieldname] = part.value.slice(0, rule.maxFieldChars ?? 4_000);
      }
    }
  } catch (error) {
    throw translate(error, rule);
  }
  return { files, fields };
}

/** @fastify/multipart's limit errors, in words. */
function translate(error: unknown, rule: UploadRule): unknown {
  if (error instanceof AppError) return error;
  switch ((error as { code?: string }).code) {
    case "FST_REQ_FILE_TOO_LARGE":
      return rejected(413, `That file is too big. Files can be up to ${megabytes(rule.maxBytes)}.`);
    case "FST_FILES_LIMIT":
      return rejected(413, `Send up to ${rule.maxFiles} file${rule.maxFiles === 1 ? "" : "s"} at a time.`);
    case "FST_PARTS_LIMIT":
    case "FST_FIELDS_LIMIT":
      return rejected(413, "That form has too many parts.");
    case "FST_INVALID_MULTIPART_CONTENT_TYPE":
      return rejected(415, "Send the files as a form upload.");
    default:
      return error;
  }
}

/** The biggest limits any multipart route has; each route's own rule is tighter. */
const PLUGIN_LIMITS = { fileSize: 10 * MB, files: 4, fields: 10, fieldSize: 128 * 1024, parts: 20, headerPairs: 200 };

/**
 * Registers routes that take multipart/form-data. Anywhere else a multipart request gets a 415, and JSON bodies
 * keep the 64 KB limit. Give each route a `bodyLimit` big enough for its files (see UPLOAD_BODY_LIMIT).
 */
export function multipartScope(app: FastifyInstance, routes: (scope: FastifyInstance) => void) {
  app.register(async (scope) => {
    await scope.register(multipart, { limits: PLUGIN_LIMITS });
    routes(scope);
  });
}

/** A route body limit that fits `rule`'s files and form overhead. */
export const uploadBodyLimit = (rule: UploadRule) => (rule.maxTotalBytes ?? rule.maxBytes * rule.maxFiles) + 256 * 1024;
