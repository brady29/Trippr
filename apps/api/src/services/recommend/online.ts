import type { OnlineRecommendationMetrics } from "@gadaboo/contracts";
import type { ShownOutcome } from "../../repositories/recommend";

/**
 * How the suggestions do with real groups (the offline evaluation used
 * simulated ones). A suggestion counts as taken when the member voted it up
 * after it was shown, or it is planned at that stop; as turned down when they
 * voted it down. Counts only: nothing about who or which trip.
 */
export function onlineMetrics(rows: readonly ShownOutcome[], since: string): OnlineRecommendationMetrics {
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
  };
}
