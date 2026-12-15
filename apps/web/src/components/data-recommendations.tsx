"use client";

import type { OnlineRecommendationMetrics } from "@gadaboo/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Panel } from "./ui";

const REASON: Record<string, string> = {
  similar: "Like a place the group liked",
  tag: "A kind of place the group likes",
  rank: "The city's ranking",
};
const pct = (r: number | null) => (r == null ? "–" : `${Math.round(r * 100)}%`);

/**
 * "Suggested for this stop" with real groups: of the suggestions people were
 * shown, how many they voted up or planned. The offline evaluation used
 * simulated groups; this is the check against reality. Counts only.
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
            <div className="grid gap-4 sm:grid-cols-2">
              <table className="w-full text-xs">
                <caption className="mb-1 text-left text-[10px] uppercase tracking-[0.14em] text-ink-faint">By reason given</caption>
                <tbody>
                  {m.byReason.map((r) => (
                    <tr key={r.because} className="border-t border-line">
                      <td className="py-1">{REASON[r.because] ?? r.because}</td>
                      <td className="py-1 text-right font-mono">{r.shown}</td>
                      <td className="py-1 text-right font-mono">{pct(r.takenRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table className="w-full text-xs">
                <caption className="mb-1 text-left text-[10px] uppercase tracking-[0.14em] text-ink-faint">By position in the list</caption>
                <tbody>
                  {m.byPosition.map((p) => (
                    <tr key={p.position} className="border-t border-line">
                      <td className="py-1">{p.position === 6 ? "6th and below" : `#${p.position}`}</td>
                      <td className="py-1 text-right font-mono">{p.shown}</td>
                      <td className="py-1 text-right font-mono">{pct(p.takenRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-ink-faint">Columns: suggestions shown, and the share taken. Each person counts a suggestion once, the first time they see it.</p>
          </>
        )}
      </div>
    </Panel>
  );
}
