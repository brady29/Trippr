import type { PairCandidate } from "../../repositories/taste";

/**
 * The quiz's "this or that": six pairs of real catalogue places chosen to split taste. Each template sets two kinds
 * of place against each other; both sides come from one city when one has both, so the choice is about the kind of
 * day and not the city. Pure: the service reads the candidates and adds the photos.
 */

export interface PairTemplate {
  question: string;
  a: readonly string[];
  b: readonly string[];
}

export const PAIR_TEMPLATES: readonly PairTemplate[] = [
  { question: "A temple or a night market", a: ["temple_shrine"], b: ["street_food", "market"] },
  { question: "A hike or a spa", a: ["hike", "nature_spot"], b: ["onsen_spa"] },
  { question: "A museum or a night out", a: ["museum", "gallery"], b: ["nightlife", "bar"] },
  { question: "A view or the shops", a: ["viewpoint", "landmark"], b: ["shopping", "electronics"] },
  { question: "Old streets or rides", a: ["historic_site", "castle_palace"], b: ["theme_park", "arcade_gaming"] },
  { question: "A garden or a game", a: ["park_garden"], b: ["sports_venue", "sport_activity"] },
  // Spares, for catalogues missing some of the kinds above.
  { question: "A beach or a gallery", a: ["beach"], b: ["gallery"] },
  { question: "A café or a castle", a: ["cafe", "dessert_bakery"], b: ["castle_palace", "monument"] },
];

export const PAIR_CATEGORIES = [...new Set(PAIR_TEMPLATES.flatMap((t) => [...t.a, ...t.b]))];

export const MAX_PAIRS = 6;

export interface PickedPair {
  question: string;
  a: PairCandidate;
  b: PairCandidate;
}

/** A small stable hash, so one person sees the same pairs each time they open the quiz. */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

const better = (x: PairCandidate, y: PairCandidate) => Number(y.hasQid) - Number(x.hasQid) || x.rank - y.rank || x.id.localeCompare(y.id);

/**
 * Up to six pairs from the candidates. A city is used once while others are left, the best-known places (a Wikidata
 * item, then the city's own rank) are taken first, and no place is used twice.
 */
export function pickPairs(candidates: readonly PairCandidate[], seed = 0, max = MAX_PAIRS): PickedPair[] {
  const used = new Set<string>();
  const usedCities = new Map<string, number>();
  const out: PickedPair[] = [];
  const cities = [...new Set(candidates.map((c) => c.cityCode))].sort();
  // Rotate the city order by the seed, so different people start in different places.
  const start = cities.length ? seed % cities.length : 0;
  const order = new Map([...cities.slice(start), ...cities.slice(0, start)].map((c, i) => [c, i]));
  const side = (kinds: readonly string[], city?: string) =>
    candidates.filter((c) => kinds.includes(c.category) && !used.has(c.id) && (city === undefined || c.cityCode === city)).sort(better)[0];

  for (const template of PAIR_TEMPLATES) {
    if (out.length >= max) break;
    const both = cities
      .filter((city) => side(template.a, city) && side(template.b, city))
      .sort((x, y) => (usedCities.get(x) ?? 0) - (usedCities.get(y) ?? 0) || order.get(x)! - order.get(y)!);
    const city = both[0];
    const a = city ? side(template.a, city) : side(template.a);
    if (!a) continue;
    used.add(a.id);
    const b = city ? side(template.b, city) : side(template.b);
    if (!b) {
      used.delete(a.id);
      continue;
    }
    used.add(b.id);
    for (const c of new Set([a.cityCode, b.cityCode])) usedCities.set(c, (usedCities.get(c) ?? 0) + 1);
    out.push({ question: template.question, a, b });
  }
  return out;
}
