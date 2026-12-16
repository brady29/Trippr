"use client";

import type { AiUsageMetrics } from "@gadaboo/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Panel } from "./ui";

const FEATURE: Record<string, string> = {
  assistant: "Trip assistant and chat",
  planner: "Trip setup",
  inbox: "Inbox reader",
  lookup: "Link lookup",
  seed: "Start from a link",
  camera: "Camera",
  guide: "Guide write-ups",
  taste: "Taste persona",
};
const PROVIDER: Record<string, string> = { gemini: "Gemini on Vertex AI", anthropic: "Claude on the Anthropic API" };

const pct = (r: number | null) => (r == null ? "–" : `${Math.round(r * 100)}%`);
const usd = (n: number | null) => (n == null ? "–" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`);
const num = (n: number | null) => (n == null ? "–" : n.toLocaleString("en-CA"));

/**
 * AI in use: every AI feature asks one Model (Gemini or Claude behind the same interface), and each answer is
 * counted with what it cost. Last 7 days; counts and averages only.
 */
export function DataAi() {
  const q = useQuery({ queryKey: ["data-ai"], queryFn: () => api<AiUsageMetrics>("/data/ai"), staleTime: 60_000 });
  const m = q.data;
  if (!m) return null;
  return (
    <Panel title="AI in use">
      <div className="space-y-3 text-sm" data-testid="data-ai">
        <p className="text-ink-soft">
          Every AI feature asks one model interface with tools, a token budget and a deadline; the provider behind it is a setting.{" "}
          {m.provider ? (
            <>
              Now: <strong>{PROVIDER[m.provider] ?? m.provider}</strong>.
            </>
          ) : (
            <>AI is off on this server.</>
          )}
        </p>
        {m.features.length === 0 ? (
          <p className="text-ink-soft">No AI answers in the last {m.days} days.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-xs">
              <caption className="mb-1 text-left text-[10px] uppercase tracking-[0.14em] text-ink-faint">Last {m.days} days, by feature</caption>
              <thead>
                <tr className="text-left text-ink-faint">
                  <th className="py-1 font-normal">Feature</th>
                  <th className="py-1 text-right font-normal">Answers</th>
                  <th className="py-1 text-right font-normal">Came back</th>
                  <th className="py-1 text-right font-normal">Cost per answer</th>
                  <th className="py-1 text-right font-normal">Tokens in / out</th>
                </tr>
              </thead>
              <tbody>
                {m.features.map((f) => (
                  <tr key={f.feature} className="border-t border-line">
                    <td className="py-1">{FEATURE[f.feature] ?? f.feature}</td>
                    <td className="py-1 text-right font-mono">{num(f.answers)}</td>
                    <td className="py-1 text-right font-mono">{pct(f.successRate)}</td>
                    <td className="py-1 text-right font-mono">{usd(f.avgCostUsd)}</td>
                    <td className="py-1 text-right font-mono">
                      {num(f.avgInputTokens)} / {num(f.avgOutputTokens)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-ink-faint">
          Cost is estimated from token counts at list prices, and covers every model call an answer took. An answer that didn&apos;t come back ran
          out of time, was turned down, or found the model busy; one the person stopped isn&apos;t counted.
        </p>
      </div>
    </Panel>
  );
}
