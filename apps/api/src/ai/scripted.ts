import { RoundFailure, type ModelAdapter, type RoundFailureReason, type RoundReply, type RoundRequest } from "./adapter";
import type { Finish, Place, Purpose, Source, Usage } from "./model";

export interface ScriptCall {
  /** Given one when left out (call-1, call-2, ...). */
  id?: string;
  name: string;
  args?: unknown;
}

/** One round's reply. Fields combine: text and calls, an answer with its sources, and so on. */
export interface ScriptReply {
  text?: string;
  /** Sent as JSON text. */
  answer?: unknown;
  call?: ScriptCall;
  calls?: ScriptCall[];
  /** Missing fields default to a direct web result with no title. */
  sources?: (Partial<Source> & { url: string })[];
  places?: (Omit<Place, "placeId"> & { placeId?: string | null })[];
  searched?: boolean;
  /** "done" unless given. */
  finish?: Finish;
  /** Features this round turned down; each is reported once per purpose, as a real adapter remembers them. */
  degraded?: string[];
  /** Waits this long first (stopped by the request's signal). */
  delayMs?: number;
  /** The adapter's record of the turn; one naming the round and call ids unless given. */
  carry?: unknown;
  usage?: Usage;
}

export interface ScriptFailure {
  fail: RoundFailureReason;
  message?: string;
  retryable?: boolean;
  delayMs?: number;
}

/** A reply, a failure, or a function that picks one from the request (it may wait, to hold a round open). */
export type ScriptStep = ScriptReply | ScriptFailure | ((request: RoundRequest) => ScriptStep | Promise<ScriptStep>);

export interface ScriptedAdapter extends ModelAdapter {
  /**
   * What the next rounds for `purpose` answer: one step per round, in order. A single function answers every round
   * (for requests that run side by side). Replaces the purpose's script and forgets its recorded requests.
   */
  script(purpose: Purpose, steps: ScriptStep[] | ((request: RoundRequest) => ScriptStep | Promise<ScriptStep>)): void;
  /** Every round request for `purpose` so far, as sent (copies). */
  requests(purpose: Purpose): RoundRequest[];
}

const CHUNK = 12;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new RoundFailure("aborted"));
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RoundFailure("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** A ModelAdapter that plays scripted rounds, for tests: no network, and the Model's own loop runs for real. */
export function createScriptedAdapter(): ScriptedAdapter {
  const scripts = new Map<Purpose, ScriptStep[] | ((request: RoundRequest) => ScriptStep | Promise<ScriptStep>)>();
  const recorded = new Map<Purpose, RoundRequest[]>();
  const off = new Map<Purpose, Set<string>>();
  let ids = 0;
  let rounds = 0;

  return {
    script(purpose, steps) {
      scripts.set(purpose, Array.isArray(steps) ? [...steps] : steps);
      recorded.set(purpose, []);
    },

    requests: (purpose) => recorded.get(purpose) ?? [],

    async round(request, signal, onText): Promise<RoundReply> {
      const copy = structuredClone(request);
      recorded.set(request.purpose, [...(recorded.get(request.purpose) ?? []), copy]);
      const script = scripts.get(request.purpose);
      if (!script) throw new Error(`The scripted model has no script for "${request.purpose}"`);
      let step: ScriptStep | undefined = typeof script === "function" ? script : script.shift();
      if (!step) throw new Error(`The scripted model's "${request.purpose}" script ran out`);
      while (typeof step === "function") step = await step(copy);
      if (step.delayMs) await wait(step.delayMs, signal);
      if (signal.aborted) throw new RoundFailure("aborted");
      if ("fail" in step) throw new RoundFailure(step.fail, { message: step.message, retryable: step.retryable });

      const round = ++rounds;
      const text = step.text ?? (step.answer === undefined ? "" : JSON.stringify(step.answer));
      // Streamed in small pieces, as a provider does.
      for (let i = 0; i < text.length; i += CHUNK) {
        onText(text.slice(i, i + CHUNK));
        await Promise.resolve();
      }
      const calls = [...(step.call ? [step.call] : []), ...(step.calls ?? [])].map((c) => ({ id: c.id ?? `call-${++ids}`, name: c.name, args: c.args ?? {} }));
      const turnedOff = off.get(request.purpose) ?? new Set<string>();
      off.set(request.purpose, turnedOff);
      const degraded = (step.degraded ?? []).filter((f) => !turnedOff.has(f));
      for (const f of degraded) turnedOff.add(f);
      return {
        text,
        calls,
        carry: step.carry ?? { round, calls: calls.map((c) => c.id) },
        finish: step.finish ?? "done",
        sources: (step.sources ?? []).map((s) => ({ kind: "web", direct: true, title: null, site: null, citedText: null, ...s })),
        places: (step.places ?? []).map((p) => ({ placeId: null, ...p })),
        searched: step.searched ?? false,
        degraded,
        usage: step.usage ?? null,
      };
    },
  };
}
