import { AsyncLocalStorage } from "node:async_hooks";
import type { Purpose } from "./model";

/** What one answer used: every provider call made while it was worked out. */
export interface AnswerUsage {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

/** How one answer from the Model ended, for the Data page's "AI in use" (see AiBudget.observe). */
export interface AnswerOutcome extends AnswerUsage {
  purpose: Purpose;
  /** null when the answer came back; otherwise the ModelError reason ("timeout", "busy"...). */
  failed: string | null;
  ms: number;
}

const current = new AsyncLocalStorage<AnswerUsage>();

/** Runs one answer with a fresh tally that every provider call made inside it adds to. */
export function tallyAnswer<T>(work: () => Promise<T>): { usage: AnswerUsage; result: Promise<T> } {
  const usage: AnswerUsage = { costUsd: 0, inputTokens: 0, outputTokens: 0, calls: 0 };
  return { usage, result: current.run(usage, work) };
}

/** One provider call's tokens and estimated cost, added to the answer being worked out (if any). */
export function meterCall(costUsd: number, tokens: { inputTokens: number; outputTokens: number }) {
  const usage = current.getStore();
  if (!usage) return;
  usage.costUsd += costUsd;
  usage.inputTokens += tokens.inputTokens;
  usage.outputTokens += tokens.outputTokens;
  usage.calls += 1;
}
