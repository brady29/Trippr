"use client";

import type { OnlineRecommendationMetrics, SwipeMetrics } from "@trippr/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Panel } from "./ui";

const REASON: Record<string, string> = {
  similar: "Like a place the group liked",
  tag: "A kind of place the group likes",
  rank: "The city's ranking",
};
const RANKER: Record<string, string> = {
  model: "Learned model",
  rules: "Hand-tuned rules",
  unknown: "Not recorded",
};
const SOURCE: Record<string, string> = {
  model: "The model's pick",
  explore: "Explore card",
  rules: "Votes, then score",
  unknown: "Not recorded",
};
const pct = (r: number | null) => (r == null ? "–" : `${Math.round(r * 100)}%`);

function Breakdown({ caption, rows }: { caption: string; rows: { key: string; label: string; count: number; rate: number | null }[] }) {
  return (
    <table className="w-full text-xs">
      <caption className="mb-1 text-left text-[10px] uppercase tracking-[0.14em] text-ink-faint">{caption}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="border-t border-line">
            <td className="py-1">{r.label}</td>
            <td className="py-1 text-right font-mono">{r.count}</td>
            <td className="py-1 text-right font-mono">{pct(r.rate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** How the swipe deck does: the share of yes among yes-or-no swipes, by ranker, by why a card was there and by position. */
function SwipeNumbers({ s }: { s: SwipeMetrics }) {
  if (s.swipes === 0) {
    return <p className="text-ink-soft">No swipes recorded yet. Once people swipe, this shows how often they say yes, and whether the learned order helps.</p>;
  }
  const rows = (groups: SwipeMetrics["byRanker"], labels: Record<string, string>) =>
    groups.map((g) => ({ key: g.key, label: labels[g.key] ?? g.key, count: g.swipes, rate: g.yesRate }));
  return (
    <>
      <p>
        Since {s.since}, people swiped <strong>{s.swipes.toLocaleString("en-CA")}</strong> cards: <strong>{s.yes.toLocaleString("en-CA")}</strong> yes or must do,{" "}
        {s.no.toLocaleString("en-CA")} no and {s.skip.toLocaleString("en-CA")} skipped. Yes on {pct(s.yesRate)} of the cards they decided on.
      </p>
      {!s.enough ? <p className="text-xs text-warn">Too few so far to read much into the rates.</p> : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Breakdown caption="By what ordered the deck" rows={rows(s.byRanker, RANKER)} />
        <Breakdown caption="By why the card was there" rows={rows(s.bySource, SOURCE)} />
        <Breakdown caption="By position in the deck" rows={s.byPosition.map((g) => ({ key: g.key, label: g.key === "unknown" ? "Not recorded" : `#${g.key}`, count: g.swipes, rate: g.yesRate }))} />
      </div>
      <p className="text-xs text-ink-faint">Columns: cards swiped, and the share of yes among the yes-or-no swipes (skips left out).</p>
    </>
  );
}

/**
 * "Suggested for this stop" and the swipe deck with real groups: of the suggestions people were shown, how many they
 * voted up or planned; of the cards they swiped, how many they said yes to. The offline evaluations used simulated
 * groups; this is the check against reality. Counts only.
 */
export function DataRecommendations() {
  const q = useQuery({ queryKey: ["data-recommendations"], queryFn: () => api<OnlineRecommendationMetrics>("/data/recommendations"), staleTime: 60_000 });
  const m = q.data;
  if (!m) return null;
  return (
    <Panel title="Recommendations in use">
      <div className="space-y-3 text-sm" data-testid="data-recommendations">
        {m.shown === 0 ? (
          <p className="text-ink-soft">No suggestions have been shown yet. Once people open “Suggested for this stop”, this shows how many they go on to like or plan.</p>
        ) : (
          <>
            <p>
              Since {m.since}, people were shown <strong>{m.shown.toLocaleString("en-CA")}</strong> suggestions and took{" "}
              <strong>{m.taken.toLocaleString("en-CA")}</strong> ({pct(m.takenRate)}): voted up after seeing them, or planned. {m.turnedDown} were voted down.
            </p>
            {!m.enough ? <p className="text-xs text-warn">Too few so far to read much into the rates.</p> : null}
            <div className="grid gap-4 sm:grid-cols-3">
              <Breakdown caption="By reason given" rows={m.byReason.map((r) => ({ key: r.because, label: REASON[r.because] ?? r.because, count: r.shown, rate: r.takenRate }))} />
              <Breakdown
                caption="By position in the list"
                rows={m.byPosition.map((p) => ({ key: String(p.position), label: p.position === 6 ? "6th and below" : `#${p.position}`, count: p.shown, rate: p.takenRate }))}
              />
              <Breakdown caption="By what ordered the list" rows={(m.byRanker ?? []).map((r) => ({ key: r.ranker, label: RANKER[r.ranker] ?? r.ranker, count: r.shown, rate: r.takenRate }))} />
            </div>
            <p className="text-xs text-ink-faint">Columns: suggestions shown, and the share taken. Each person counts a suggestion once, the first time they see it.</p>
          </>
        )}
        <h3 className="pt-2 text-[11px] uppercase tracking-[0.14em] text-ink-faint">Swipe deck</h3>
        {m.swipes ? <SwipeNumbers s={m.swipes} /> : null}
      </div>
    </Panel>
  );
}
