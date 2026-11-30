import type { DeckCandidate } from "../../repositories/recommend";
import type { Ranker } from "./learn";
import { features, predict, type Model, type TasteIndex } from "./model";

/**
 * The order of the swipe deck for one member, with no database in it.
 *
 * "rules" is the order the deck always had: the group's net votes, then its own ideas, then the catalogue's score.
 * "model" puts the cards this member is most likely to say yes to first, with two guards so the deck does not become an
 * echo of the first few swipes:
 *  - every `exploreEvery`-th card is an explore card: the best card in the category this member has said least about
 *    (counting what this deck already holds), so the model keeps getting evidence on everything;
 *  - no more than `maxRun` cards of one category in a row while another is available.
 * Cards the member skipped before go to the back. Deterministic: ties go to the id.
 */

export type DeckSource = "model" | "explore" | "rules";

export interface DeckPick {
  id: string;
  position: number;
  source: DeckSource;
  /** The model's chance of a yes, 0..1; null for the rules' order. */
  score: number | null;
}

export const DECK_TUNING = { exploreEvery: 5, maxRun: 2 } as const;

export function rulesOrder(candidates: readonly DeckCandidate[]): DeckCandidate[] {
  return [...candidates].sort(
    (a, b) =>
      b.votes - a.votes ||
      Number(a.catalogue) - Number(b.catalogue) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
}

export interface DeckInput {
  candidates: readonly DeckCandidate[];
  userId: string;
  ranker: Ranker;
  /** Needed for "model". */
  model?: Pick<Model, "weights">;
  index?: TasteIndex;
  /** Cards this member skipped before. */
  skipped: ReadonlySet<string>;
  limit: number;
  tuning?: { exploreEvery: number; maxRun: number };
}

export function orderDeck(input: DeckInput): DeckPick[] {
  const { candidates, limit } = input;
  if (input.ranker === "rules" || !input.model || !input.index) {
    return rulesOrder(candidates)
      .slice(0, limit)
      .map((c, i) => ({ id: c.id, position: i + 1, source: "rules", score: null }));
  }
  const tuning = input.tuning ?? DECK_TUNING;
  const { model, index, userId } = input;
  const scored = candidates.map((c) => ({ c, p: predict(model, features(index, userId, c.id)) }));
  const byScore = (a: (typeof scored)[number], b: (typeof scored)[number]) => b.p - a.p || a.c.id.localeCompare(b.c.id);
  const fresh = scored.filter((s) => !input.skipped.has(s.c.id)).sort(byScore);
  const later = scored.filter((s) => input.skipped.has(s.c.id)).sort(byScore);

  // How much this member has said about each category, and what the deck holds so far.
  const said = new Map<string, number>();
  for (const [category, lean] of index.members.get(userId)?.category ?? []) said.set(category, lean.up + lean.down);
  const keyOf = (c: DeckCandidate) => c.category ?? "other";

  const picks: DeckPick[] = [];
  const used = new Set<string>();
  const take = (s: (typeof scored)[number], source: DeckSource) => {
    used.add(s.c.id);
    picks.push({ id: s.c.id, position: picks.length + 1, source, score: Math.round(s.p * 1000) / 1000 });
    said.set(keyOf(s.c), (said.get(keyOf(s.c)) ?? 0) + 1);
  };

  while (picks.length < limit) {
    const open = fresh.filter((s) => !used.has(s.c.id));
    if (!open.length) break;
    const position = picks.length + 1;
    if (position % tuning.exploreEvery === 0 && open.length > 1) {
      // The least-heard-of category among the open cards; ties go to the category with the better best card.
      let best: (typeof scored)[number] | null = null;
      let bestSaid = Infinity;
      for (const s of open) {
        const n = said.get(keyOf(s.c)) ?? 0;
        if (n < bestSaid) {
          bestSaid = n;
          best = s;
        }
      }
      take(best!, "explore");
      continue;
    }
    const recent = picks.slice(-tuning.maxRun).map((p) => keyOf(candidates.find((c) => c.id === p.id)!));
    const crowded = recent.length === tuning.maxRun && recent.every((k) => k === recent[0]) ? recent[0] : null;
    const next = (crowded ? open.find((s) => keyOf(s.c) !== crowded) : undefined) ?? open[0]!;
    take(next, "model");
  }
  for (const s of later) {
    if (picks.length >= limit) break;
    take(s, "model");
  }
  return picks;
}
