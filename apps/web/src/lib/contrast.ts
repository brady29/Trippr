/**
 * Lettering on a fill whose colour comes from data (a country's colour on the trip strip): white on a dark fill,
 * black on a light one. White on the amber used for China was 2.3:1; the right ink is about 9:1. With true black
 * and white to choose from, the better of the two is never below 4.58:1 on any colour, so it always passes AA.
 */
const DARK_INK = "#000000";
const LIGHT_INK = "#ffffff";

function channels(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

/** WCAG relative luminance of "#rrggbb" (or "#rgb"); null for anything else. */
export function luminance(hex: string): number | null {
  const rgb = channels(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two hex colours (1 to 21); null if either isn't one. */
export function contrastRatio(a: string, b: string): number | null {
  const la = luminance(a);
  const lb = luminance(b);
  if (la == null || lb == null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The ink that reads best on this fill. An unknown colour gets white, which suits the dark fallback fill. */
export function inkOn(fill: string | null | undefined): string {
  if (!fill) return LIGHT_INK;
  const dark = contrastRatio(fill, DARK_INK);
  const light = contrastRatio(fill, LIGHT_INK);
  if (dark == null || light == null) return LIGHT_INK;
  return dark >= light ? DARK_INK : LIGHT_INK;
}
