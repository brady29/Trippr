import type { OnlineRecommendationMetrics, SwipeGroup, SwipeMetrics } from "@trippr/contracts";
import type { ShownOutcome, SwipeOutcome } from "../../repositories/recommend";

/**
 * How the suggestions do with real groups (the offline evaluation used
 * simulated ones). A suggestion counts as taken when the member voted it up
 * after it was shown, or it is planned at that stop; as turned down when they
 * voted it down. Counts only: nothing about who or which trip.
 */
export function onlineMetrics(rows: readonly ShownOutcome[], since: string, swipes: readonly SwipeOutcome[] = []): OnlineRecommendationMetrics {
  const outcome = (r: ShownOutcome) => {
    const afterShown = r.votedAt != null && r.votedAt >= r.shownAt;
    if ((r.vote ?? 0) > 0 && afterShown) return "taken";
    if (r.planned) return "taken";
    if ((r.vote ?? 0) < 0 && afterShown) return "turnedDown";
    return "none";
  };
  const tally = <K extends string>(key: (r: ShownOutcome) => K) => {
    const groups = new Map<K, { shown: number; taken: number; turnedDown: number }>();
    for (const r of rows) {
      const k = key(r);
      const g = groups.get(k) ?? { shown: 0, taken: 0, turnedDown: 0 };
      g.shown++;
      const o = outcome(r);
      if (o === "taken") g.taken++;
      if (o === "turnedDown") g.turnedDown++;
      groups.set(k, g);
    }
    return groups;
  };
  const all = tally(() => "all").get("all") ?? { shown: 0, taken: 0, turnedDown: 0 };
  const rate = (g: { shown: number; taken: number }) => (g.shown ? Math.round((g.taken / g.shown) * 1000) / 1000 : null);
  return {
    since,
    shown: all.shown,
    taken: all.taken,
    turnedDown: all.turnedDown,
    takenRate: rate(all),
    enough: all.shown >= 30,
    byReason: [...tally((r) => r.because)].map(([because, g]) => ({ because, ...g, takenRate: rate(g) })).sort((a, b) => b.shown - a.shown),
    byPosition: [...tally((r) => String(Math.min(r.position, 6)))]
      .map(([position, g]) => ({ position: Number(position), ...g, takenRate: rate(g) }))
      .sort((a, b) => a.position - b.position),
    byRanker: [...tally((r) => r.ranker)].map(([ranker, g]) => ({ ranker, ...g, takenRate: rate(g) })).sort((a, b) => a.ranker.localeCompare(b.ranker)),
    swipes: swipeMetrics(swipes, since),
  };
}

/** The bucket a deck position falls in. */
export const positionBucket = (position: number | null) =>
  position == null ? "unknown" : position <= 5 ? "1-5" : position <= 10 ? "6-10" : position <= 20 ? "11-20" : "21+";

/**
 * How the swipe deck does: the share of yes (and must do) among the yes-or-no swipes, overall, by what ordered the deck,
 * by why the card was there (the model's pick, an explore card, the rules) and by how far down the deck it was. Skips are
 * counted but left out of the rate. Counts only.
 */
export function swipeMetrics(rows: readonly SwipeOutcome[], since: string): SwipeMetrics {
  const group = (key: (r: SwipeOutcome) => string): SwipeGroup[] => {
    const groups = new Map<string, SwipeGroup>();
    for (const r of rows) {
      const k = key(r);
      const g = groups.get(k) ?? { key: k, swipes: 0, yes: 0, no: 0, skip: 0, yesRate: null };
      g.swipes++;
      if (r.dir === "yes" || r.dir === "must") g.yes++;
      else if (r.dir === "no") g.no++;
      else g.skip++;
      groups.set(k, g);
    }
    for (const g of groups.values()) g.yesRate = g.yes + g.no ? Math.round((g.yes / (g.yes + g.no)) * 1000) / 1000 : null;
    return [...groups.values()];
  };
  const all = group(() => "all")[0] ?? { key: "all", swipes: 0, yes: 0, no: 0, skip: 0, yesRate: null };
  const order = ["1-5", "6-10", "11-20", "21+", "unknown"];
  return {
    since,
    swipes: all.swipes,
    yes: all.yes,
    no: all.no,
    skip: all.skip,
    yesRate: all.yesRate,
    enough: all.yes + all.no >= 30,
    byRanker: group((r) => r.ranker).sort((a, b) => a.key.localeCompare(b.key)),
    bySource: group((r) => r.source).sort((a, b) => b.swipes - a.swipes || a.key.localeCompare(b.key)),
    byPosition: group((r) => positionBucket(r.position)).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)),
  };
}
