/**
 * Cover photos (docs/mindtrip-features-spec.md, P5 and feature 4). Most covers are Wikimedia Commons files;
 * Commons serves a scaled copy of any file at
 *
 *     https://upload.wikimedia.org/wikipedia/commons/thumb/<a>/<ab>/<file>/<width>px-<file>
 *
 * where <a>/<ab> are the first one and two hex digits of the MD5 of the file name (spaces as underscores).
 * The pipeline builds the same URLs (pipelines/src/gadaboo_data/covers.py, commons_thumb_url).
 */

/** The widths the browser picks from with `srcset`: phone cards, tablet and desktop cards, wide banners. */
export const COVER_WIDTHS = [320, 640, 1280] as const;
export type CoverWidth = (typeof COVER_WIDTHS)[number];

const THUMB_ROOT = "https://upload.wikimedia.org/wikipedia/commons/thumb/";
const FILE_ROOT = "https://upload.wikimedia.org/wikipedia/commons/";

/** A Commons file name as its URLs spell it: no "File:" prefix, underscores for spaces, first letter upper case. */
export function commonsFileKey(name: string): string {
  const bare = name.trim().replace(/^file:/i, "").replace(/ /g, "_");
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** The URL path of a scaled copy of a Commons file; null for kinds Commons can't scale to a photo. */
export function commonsThumbUrl(file: string, width: number): string | null {
  const key = commonsFileKey(file);
  if (!key || /\.(tiff?|pdf|djvu|webm|ogv|ogg|mp4|mpe?g)$/i.test(key)) return null;
  const hash = md5(key);
  const name = encodeURIComponent(key);
  // An SVG is drawn to a PNG of the width asked for.
  const suffix = /\.svg$/i.test(key) ? ".png" : "";
  return `${THUMB_ROOT}${hash[0]}/${hash.slice(0, 2)}/${name}/${Math.round(width)}px-${name}${suffix}`;
}

/** The widths worth asking for: never wider than the original (Commons won't upscale), always at least one. */
export function coverWidths(originalWidth: number | null | undefined): number[] {
  if (!originalWidth || originalWidth <= 0) return [...COVER_WIDTHS];
  const fits = COVER_WIDTHS.filter((w) => w < originalWidth);
  return fits.length ? fits : [COVER_WIDTHS[0]];
}

/** `srcset` for a Commons file, e.g. "…/320px-X.jpg 320w, …/640px-X.jpg 640w". Empty when it can't be scaled. */
export function commonsSrcSet(file: string, originalWidth?: number | null): string {
  return coverWidths(originalWidth)
    .map((w) => {
      const url = commonsThumbUrl(file, w);
      return url ? `${url} ${w}w` : null;
    })
    .filter(Boolean)
    .join(", ");
}

/**
 * The Commons file behind an upload.wikimedia.org URL (a scaled copy or the original), so a photo the media
 * lookup found can be shown at the three widths too. Null for any other URL.
 */
export function commonsFileFromUrl(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(FILE_ROOT)) return null;
  const rest = url.slice(FILE_ROOT.length).split(/[?#]/)[0]!;
  const thumb = /^thumb\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+)\/[^/]+$/.exec(rest);
  const original = /^[0-9a-f]\/[0-9a-f]{2}\/([^/]+)$/.exec(rest);
  const raw = thumb?.[1] ?? original?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw).replace(/_/g, " ");
  } catch {
    return null;
  }
}

// --- MD5 (RFC 1321), small and synchronous so it runs the same in the browser and in Node -------------------

const SHIFTS = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

/** The MD5 of a string's UTF-8 bytes, as 32 lower-case hex digits. */
export function md5(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const blocks = ((bytes.length + 8) >>> 6) + 1;
  const words = new Uint32Array(blocks * 16);
  for (let i = 0; i < bytes.length; i++) words[i >>> 2]! |= bytes[i]! << ((i % 4) * 8);
  words[bytes.length >>> 2]! |= 0x80 << ((bytes.length % 4) * 8);
  const bits = bytes.length * 8;
  words[blocks * 16 - 2] = bits >>> 0;
  words[blocks * 16 - 1] = Math.floor(bits / 2 ** 32) >>> 0;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  for (let block = 0; block < blocks; block++) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + K[i]! + words[block * 16 + g]!) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((sum << SHIFTS[i]!) | (sum >>> (32 - SHIFTS[i]!)))) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  return [a0, b0, c0, d0].map((w) => Array.from({ length: 4 }, (_, i) => ((w >>> (i * 8)) & 0xff).toString(16).padStart(2, "0")).join("")).join("");
}
