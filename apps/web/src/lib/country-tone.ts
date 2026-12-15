/**
 * Country colours on the timeline, the trip strip and the stop cards. The seed stores one colour per country; some
 * are a violet and bright primaries that fight the pass's orange. Each stored colour is drawn as its partner in a set
 * made for the Boarding Pass palette: the same family, a little deeper and greyer, and no violet. A colour the set
 * doesn't know is drawn as stored; no colour at all is a slate grey.
 */
const TONES: Record<string, string> = {
  "#d94f4f": "#c4553b", // red → brick
  "#e0a030": "#d9a441", // amber → sand gold
  "#8e5cc7": "#3f8a86", // violet → sea teal
  "#5c7cc7": "#3d5a99", // blue → pass navy-blue
  "#3fa7a0": "#2f8c8a", // teal → deep teal
  "#4f86d9": "#4a7fc1", // azure → sky
  "#3f9b5a": "#4e8a4a", // green → field green
  "#c75c8e": "#b35d73", // pink → dusty rose
  "#a0763f": "#9b7240", // brown → tan
  "#3f6b9b": "#345e86", // steel → harbour blue
  "#c7465c": "#b84a4f", // crimson → brick red
  "#5a6fb0": "#56709e", // periwinkle → slate blue
  "#a34a6a": "#8f4f5e", // plum → mulberry
};

export const NO_COUNTRY_TONE = "#5f6880";

export function countryTone(color: string | null | undefined): string {
  if (!color) return NO_COUNTRY_TONE;
  return TONES[color.trim().toLowerCase()] ?? color;
}
