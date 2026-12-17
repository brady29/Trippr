import { inflateSync } from "node:zlib";
import type { UploadKind } from "@gadaboo/contracts";

/**
 * What a file really is, from its first bytes, whatever its name or declared type say. Pure functions, so they're
 * tested on their own (test/uploads-unit.test.ts).
 */

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
const startsWith = (bytes: Uint8Array, sig: readonly number[], at = 0) => bytes.length >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);

/** HEIC and HEIF brands (AVIF is a different codec and isn't taken). */
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);
/** MP4 and M4A brands, as Safari's recorder and phones write them. */
const MP4_BRANDS = /^(iso[2-9m]|isom|mp4[12]|M4A |M4V |M4B |dash|avc1|f4v |f4a |3gp[4-9]|3g2[a-c]|qt {2})$/;

/** The kind of file these bytes start like, or null when it's none Gadaboo takes. */
export function sniff(bytes: Uint8Array): UploadKind | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a")) return "gif";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp";
  // A PDF's header may come after a little junk (the spec allows 1 KB of it).
  if (bytes.length >= 5 && Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")) return "pdf";
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return Buffer.from(bytes.subarray(0, 64)).includes("webm") ? "webm" : null;
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp") {
    const major = ascii(bytes, 8, 12);
    // A box's compatible brands follow the major brand and its version; mif1 files say heic there.
    const size = Math.min(bytes.length, ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0, 64);
    const compatible: string[] = [];
    for (let i = 16; i + 4 <= size; i += 4) compatible.push(ascii(bytes, i, i + 4));
    if (HEIC_BRANDS.has(major) || compatible.some((b) => b === "heic" || b === "heix")) return "heic";
    if (MP4_BRANDS.test(major)) return "mp4";
    return null;
  }
  return null;
}

/** The types a browser may declare for each kind. */
const DECLARED: Record<UploadKind, readonly string[]> = {
  jpeg: ["image/jpeg", "image/jpg", "image/pjpeg"],
  png: ["image/png"],
  webp: ["image/webp"],
  heic: ["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"],
  gif: ["image/gif"],
  pdf: ["application/pdf", "application/x-pdf"],
  webm: ["audio/webm", "video/webm"],
  mp4: ["audio/mp4", "video/mp4", "audio/x-m4a", "audio/m4a", "audio/aac", "video/quicktime"],
};

/** The type Gemini (and a stored file) gets for each kind. */
export const MIME: Record<UploadKind, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  gif: "image/gif",
  pdf: "application/pdf",
  webm: "audio/webm",
  mp4: "audio/mp4",
};

export const isImage = (kind: UploadKind) => kind === "jpeg" || kind === "png" || kind === "webp" || kind === "heic" || kind === "gif";
export const isAudio = (kind: UploadKind) => kind === "webm" || kind === "mp4";

/**
 * Whether a declared type fits what the bytes are. Parameters (";codecs=opus") are ignored. A browser that declares
 * nothing useful (empty, or application/octet-stream, as some do for HEIC) is taken at the bytes' word.
 */
export function declaredMatches(declared: string | null | undefined, kind: UploadKind): boolean {
  const type = (declared ?? "").split(";")[0]!.trim().toLowerCase();
  if (!type || type === "application/octet-stream") return true;
  return DECLARED[kind].includes(type);
}

const PAGE = /\/Type\s*\/Page(?![A-Za-z])/g;
const count = (text: string) => text.match(PAGE)?.length ?? 0;

/**
 * How many pages a PDF has: its page objects, counted in the file and in any compressed object streams (where
 * PDF 1.5 and later can keep them). An incremental save can repeat a page, which only makes the count stricter.
 * Zero means no page could be found.
 */
export function pdfPageCount(bytes: Uint8Array): number {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = buf.toString("latin1");
  let pages = count(text);
  const objStm = /\/Type\s*\/ObjStm/g;
  let inflated = 0;
  for (let m = objStm.exec(text); m; m = objStm.exec(text)) {
    const start = text.indexOf("stream", m.index);
    if (start < 0) break;
    const dataStart = start + 6 + (text[start + 6] === "\r" ? 2 : 1);
    const end = text.indexOf("endstream", dataStart);
    if (end < 0) break;
    try {
      // Capped, so a crafted PDF can't balloon in memory.
      const out = inflateSync(buf.subarray(dataStart, end), { maxOutputLength: 8 * 1024 * 1024 });
      inflated += out.length;
      pages += count(out.toString("latin1"));
    } catch {
      // Not deflated, or damaged: skip it.
    }
    if (inflated > 64 * 1024 * 1024) break;
    objStm.lastIndex = end;
  }
  return pages;
}
