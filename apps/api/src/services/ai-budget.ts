import { AsyncLocalStorage } from "node:async_hooks";
import type { AiKind, AiLimitDetails } from "@gadaboo/contracts";
import type { Config } from "../config";
import type { GraphClient } from "../db/graph";
import { AppError } from "../errors";
import { NO_USAGE, usageRepository, type UsageTotals } from "../repositories/usage";
import { meterGemini, type Gemini, type MeteredUsage } from "../ai/gemini";
import { addCost } from "../telemetry/trace";
import { meterCall, type AnswerOutcome } from "../ai/meter";
import type { Purpose } from "../ai/model";

/**
 * The AI budget: every Gemini call is counted against the caller's daily allowance and Gadaboo's daily spend.
 *
 * - **Allowances.** Before an AI feature runs, its route calls `charge(caller, kind)`: one agent turn, one trip
 *   setup, one inbox or seed read, or one camera read. Members and guests have their own limits per UTC day. Over
 *   the limit, `charge` throws a 429 with code `ai_limit`.
 * - **Spend.** Every Gemini call goes through `meter(gemini)` and every Claude request reports to `record`, which records the model's token counts and an
 *   estimated cost (prices from AI_PRICES_JSON) and writes one structured log line (`"ai call"`) for Cloud Logging.
 *   The call is credited to whoever `run` (or `guard`) said it was for.
 * - **Global budget.** Past 80% of AI_DAILY_BUDGET_USD guests are paused (429 `ai_busy`, "Gadaboo is busy, sign in
 *   to keep going"). Past 100% only members can use AI: senders who aren't members (an email from outside the
 *   trip) are paused too.
 *
 * Counters live in Redis when it's set up, otherwise in the graph as (:Usage) nodes.
 */

export type { AiKind } from "@gadaboo/contracts";

/** Who an AI call is for: a member, a guest, or null for someone Gadaboo doesn't know (an outside email). */
export interface AiCaller {
  id: string;
  guest?: boolean | null;
}
export type AiWho = AiCaller | null;

export type Limits = Record<AiKind, number>;

/** US dollars per million tokens. */
export interface Price {
  input: number;
  output: number;
}
export type Prices = Record<string, Price>;

export interface AiBudgetSettings {
  member: Limits;
  guest: Limits;
  guestsPerIp: number;
  dailyBudgetUsd: number;
  prices: Prices;
}

/**
 * "*" is used for any model AI_PRICES_JSON doesn't list (about what a Flash-class Gemini costs). Claude's list prices
 * (USD per million tokens) are here too, so AI_PROVIDER=anthropic isn't counted at Flash rates.
 */
export const DEFAULT_PRICES: Prices = {
  "*": { input: 0.3, output: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

/** AI_PRICES_JSON on top of the defaults. Bad JSON or bad entries are an error at startup, not a silent zero. */
export function parsePrices(json: string | undefined): Prices {
  if (!json) return { ...DEFAULT_PRICES };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("AI_PRICES_JSON isn't valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error('AI_PRICES_JSON must be an object like {"*": {"input": 0.3, "output": 2.5}}');
  const out: Prices = { ...DEFAULT_PRICES };
  for (const [model, price] of Object.entries(parsed as Record<string, unknown>)) {
    const p = price as Partial<Price> | null;
    if (!p || typeof p.input !== "number" || typeof p.output !== "number" || p.input < 0 || p.output < 0) {
      throw new Error(`AI_PRICES_JSON: "${model}" needs numeric input and output prices`);
    }
    out[model] = { input: p.input, output: p.output };
  }
  return out;
}

export const priceFor = (prices: Prices, model: string): Price => prices[model] ?? prices["*"] ?? DEFAULT_PRICES["*"]!;

/** The limits and prices the settings ask for. ASSISTANT_DAILY_LIMIT still sets the members' agent turns. */
export function budgetSettings(config: Config): AiBudgetSettings {
  return {
    member: {
      agent: config.AI_MEMBER_AGENT_TURNS ?? config.ASSISTANT_DAILY_LIMIT ?? 60,
      setup: config.AI_MEMBER_SETUPS,
      read: config.AI_MEMBER_READS,
      camera: config.AI_MEMBER_CAMERA,
    },
    guest: { agent: config.AI_GUEST_AGENT_TURNS, setup: config.AI_GUEST_SETUPS, read: config.AI_GUEST_READS, camera: config.AI_GUEST_CAMERA },
    guestsPerIp: config.AI_GUESTS_PER_IP,
    dailyBudgetUsd: config.AI_DAILY_BUDGET_USD,
    prices: parsePrices(config.AI_PRICES_JSON),
  };
}

// --- the math -------------------------------------------------------------------------------------------------

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/** Input is the prompt plus tool results fed back; output is the answer plus thinking (see ai/gemini/meter.ts). */
export { tokensOf } from "../ai/gemini";

export const costUsd = (usage: TokenUsage, price: Price) => (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;

/** ok; guests_paused past 80% of the budget; members_only from 100%. A budget of 0 means members only. */
export type BudgetState = "ok" | "guests_paused" | "members_only";
export function budgetState(spentUsd: number, budgetUsd: number): BudgetState {
  // In millionths of a dollar, so 80% of $0.05 is exactly $0.04.
  const spent = Math.round(spentUsd * 1_000_000);
  const budget = Math.round(budgetUsd * 1_000_000);
  if (spent >= budget) return "members_only";
  if (spent * 5 >= budget * 4) return "guests_paused";
  return "ok";
}

export const dayOf = (now: Date) => now.toISOString().slice(0, 10);

/** Seconds until the next UTC midnight, when every allowance starts again. */
export function secondsToMidnightUtc(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

const LIMIT_MESSAGE: Record<AiKind, (limit: number) => string> = {
  agent: (n) => `You've asked ${n} questions today, which is the daily limit. Ask again tomorrow.`,
  setup: (n) => `You've planned ${n} trips with Gadaboo today, which is the daily limit. Try again tomorrow.`,
  read: (n) => `Gadaboo has read ${n} messages and files for you today, which is the daily limit. Try again tomorrow.`,
  camera: (n) => `You've used ${n} camera reads today, which is the daily limit. Try again tomorrow.`,
};

export const GUESTS_PAUSED_MESSAGE = "Gadaboo is busy, sign in to keep going.";
export const MEMBERS_ONLY_MESSAGE = "Gadaboo is busy right now. Try again tomorrow.";
export const GUEST_SIGNUPS_MESSAGE = "Too many guest trips from here today. Sign in to keep going.";

/** A 429 from the AI budget, with the seconds until it resets. Routes let it through; the web shows the message. */
export class AiLimitError extends AppError {
  constructor(
    code: "ai_limit" | "ai_busy",
    message: string,
    readonly retryAfter: number,
    details?: AiLimitDetails,
  ) {
    super(429, code, message, details);
    this.name = "AiLimitError";
  }
}

// --- where the counters live -----------------------------------------------------------------------------------

export interface UsageStore {
  /** Adds to one counter for one day and returns the new totals. */
  add(key: string, day: string, delta: Partial<UsageTotals>): Promise<UsageTotals>;
  get(key: string, day: string): Promise<UsageTotals>;
  /** Forgets days before `before` (Redis keys expire by themselves). */
  prune?(before: string): Promise<void>;
  close?(): Promise<void>;
}

export type { UsageTotals } from "../repositories/usage";

/** Counters in this process (unit tests). */
export function memoryUsageStore(): UsageStore {
  const data = new Map<string, UsageTotals>();
  return {
    async add(key, day, delta) {
      const k = `${key}|${day}`;
      const cur = data.get(k) ?? { ...NO_USAGE };
      const next = {
        calls: cur.calls + (delta.calls ?? 0),
        inputTokens: cur.inputTokens + (delta.inputTokens ?? 0),
        outputTokens: cur.outputTokens + (delta.outputTokens ?? 0),
        costMicros: cur.costMicros + Math.round(delta.costMicros ?? 0),
      };
      data.set(k, next);
      return { ...next };
    },
    async get(key, day) {
      return { ...(data.get(`${key}|${day}`) ?? NO_USAGE) };
    },
    async prune(before) {
      for (const k of data.keys()) if (k.slice(k.lastIndexOf("|") + 1) < before) data.delete(k);
    },
  };
}

/** (:Usage) nodes in the graph. */
export function graphUsageStore(db: GraphClient): UsageStore {
  const repo = usageRepository(db);
  return { add: repo.add, get: repo.get, prune: repo.prune };
}

/** The slice of the redis client this store uses. */
interface RedisLike {
  hIncrBy(key: string, field: string, by: number): Promise<number>;
  hGetAll(key: string): Promise<Record<string, string>>;
  expire(key: string, seconds: number): Promise<unknown>;
  quit(): Promise<unknown>;
}

const FIELDS = ["calls", "inputTokens", "outputTokens", "costMicros"] as const;

/** Hashes in Redis, one per counter and day, kept for three days. */
export async function redisUsageStore(url: string, log: { warn(obj: unknown, msg?: string): void }): Promise<UsageStore> {
  const { createClient } = await import("redis");
  const client = createClient({ url });
  client.on("error", (err: unknown) => log.warn({ err: String(err) }, "ai budget: redis error"));
  await client.connect();
  const redis = client as unknown as RedisLike;
  const keyOf = (key: string, day: string) => `trippr:usage:${day}:${key}`;
  const read = (hash: Record<string, string>): UsageTotals => ({
    calls: Number(hash.calls ?? 0),
    inputTokens: Number(hash.inputTokens ?? 0),
    outputTokens: Number(hash.outputTokens ?? 0),
    costMicros: Number(hash.costMicros ?? 0),
  });
  return {
    async add(key, day, delta) {
      const k = keyOf(key, day);
      const added: Partial<UsageTotals> = {};
      for (const field of FIELDS) {
        const by = Math.round(delta[field] ?? 0);
        // Each counter is one atomic increment, so what it returns is exact even with other instances counting too.
        if (by) added[field] = await redis.hIncrBy(k, field, by);
      }
      await redis.expire(k, 3 * 86_400);
      return { ...read(await redis.hGetAll(k)), ...added };
    },
    async get(key, day) {
      return read(await redis.hGetAll(keyOf(key, day)));
    },
    async close() {
      await redis.quit();
    },
  };
}

// --- the budget ------------------------------------------------------------------------------------------------

interface Scope {
  who: AiWho;
  kind: AiKind | null;
}

export interface AiBudget {
  readonly settings: AiBudgetSettings;
  /** Today's allowance of `kind` for this caller. */
  limit(who: AiCaller, kind: AiKind): number;
  /** How many of today's `kind` calls this caller has used. */
  used(who: AiCaller, kind: AiKind): Promise<number>;
  /** Takes one `kind` call from the caller's allowance, or throws AiLimitError (429). Null: someone Gadaboo doesn't know. */
  charge(who: AiWho, kind: AiKind): Promise<void>;
  /** Runs `fn` with every Gemini call in it credited to `who` (for the log line and the spend counters). */
  run<T>(who: AiWho, kind: AiKind | null, fn: () => Promise<T>): Promise<T>;
  /** charge, then run. */
  guard<T>(who: AiWho, kind: AiKind, fn: () => Promise<T>): Promise<T>;
  /** Counts one new guest account from this address, or throws AiLimitError once today's are used (feature 2). */
  chargeGuestCreation(ip: string): Promise<void>;
  /** Gadaboo's estimated AI spend today, in US dollars. */
  spentToday(): Promise<number>;
  /** Records one finished Gemini call: tokens, estimated cost, and a structured log line. */
  record(model: string, usage: MeteredUsage): Promise<void>;
  /** The same Gemini, with every generateContent and generateContentStream call recorded. */
  meter(gemini: Gemini): Gemini;
  /** Counts how one Model answer ended and what it used (the Model's `observe`). Never throws. */
  observe(outcome: AnswerOutcome): void;
  /** Answers per feature over the last `days` UTC days (up to 7, today included), for the Data page. */
  answers(features: readonly Purpose[], days: number): Promise<AnswerStats[]>;
  close(): Promise<void>;
}

/** One feature's answers over some days: how many, how many failed, and what they used. */
export interface AnswerStats {
  purpose: Purpose;
  answers: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

export interface AiBudgetOptions {
  settings: AiBudgetSettings;
  store: UsageStore;
  log: { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void; error(obj: unknown, msg?: string): void };
  now?: () => Date;
}

const GLOBAL = "global";
const personKey = (who: AiCaller) => `user:${who.id}`;
const kindKey = (who: AiCaller, kind: AiKind) => `${personKey(who)}:${kind}`;
const answerKey = (purpose: Purpose, ok: boolean) => `answers:${purpose}:${ok ? "ok" : "failed"}`;

export function createAiBudget({ settings, store, log, now = () => new Date() }: AiBudgetOptions): AiBudget {
  const scope = new AsyncLocalStorage<Scope>();
  /** The last day old counters were pruned, and which budget warnings were logged on which day. */
  let pruned = "";
  const warned = new Map<string, string>();

  const limit = (who: AiCaller, kind: AiKind) => (who.guest ? settings.guest : settings.member)[kind];

  const spent = async (day: string) => (await store.get(GLOBAL, day)).costMicros / 1_000_000;

  function refuse(code: "ai_limit" | "ai_busy", message: string, kind: AiKind, max: number): never {
    const retryAfter = secondsToMidnightUtc(now());
    throw new AiLimitError(code, message, retryAfter, { kind, limit: max, retryAfter });
  }

  async function charge(who: AiWho, kind: AiKind) {
    const day = dayOf(now());
    let state: BudgetState = "ok";
    try {
      state = budgetState(await spent(day), settings.dailyBudgetUsd);
    } catch (err) {
      // The counters being unreachable shouldn't take the AI features down with them.
      log.warn({ err }, "ai budget: couldn't read today's spend");
    }
    if (who?.guest && state !== "ok") refuse("ai_busy", GUESTS_PAUSED_MESSAGE, kind, 0);
    if (!who && state === "members_only") refuse("ai_busy", MEMBERS_ONLY_MESSAGE, kind, 0);
    if (!who) return;
    const max = limit(who, kind);
    let total: UsageTotals;
    try {
      total = await store.add(kindKey(who, kind), day, { calls: 1 });
    } catch (err) {
      log.warn({ err }, "ai budget: couldn't count a call");
      return;
    }
    if (total.calls > max) {
      // Give it back, so "used" never reads more than the limit.
      await store.add(kindKey(who, kind), day, { calls: -1 }).catch(() => undefined);
      refuse("ai_limit", LIMIT_MESSAGE[kind](max), kind, max);
    }
  }

  async function record(model: string, tokens: MeteredUsage) {
    const at = now();
    const day = dayOf(at);
    const { who, kind } = scope.getStore() ?? { who: null, kind: null };
    const usage: TokenUsage = { inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens };
    const cost = costUsd(usage, priceFor(settings.prices, model));
    // On the model round's span too, so a trace shows what each answer cost, and on the answer's tally.
    addCost(cost);
    meterCall(cost, usage);
    log.info(
      {
        ai: {
          model,
          kind,
          userId: who?.id ?? null,
          guest: Boolean(who?.guest),
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedTokens: tokens.cachedTokens,
          costUsd: Math.round(cost * 1_000_000) / 1_000_000,
        },
      },
      "ai call",
    );
    const delta = { calls: 1, ...usage, costMicros: Math.round(cost * 1_000_000) };
    try {
      if (pruned !== day && store.prune) {
        pruned = day;
        await store.prune(dayOf(new Date(at.getTime() - 7 * 86_400_000)));
      }
      const total = await store.add(GLOBAL, day, delta);
      if (who) await store.add(personKey(who), day, delta);
      const state = budgetState(total.costMicros / 1_000_000, settings.dailyBudgetUsd);
      if (state !== "ok" && warned.get(state) !== day) {
        warned.set(state, day);
        const spentUsd = Math.round(total.costMicros) / 1_000_000;
        if (state === "members_only") log.error({ spentUsd, budgetUsd: settings.dailyBudgetUsd }, "ai budget: today's budget is spent; only members can use AI");
        else log.warn({ spentUsd, budgetUsd: settings.dailyBudgetUsd }, "ai budget: 80% of today's budget is spent; guests are paused");
      }
    } catch (err) {
      log.warn({ err }, "ai budget: couldn't record a call");
    }
  }

  return {
    settings,
    limit,
    async used(who, kind) {
      try {
        return (await store.get(kindKey(who, kind), dayOf(now()))).calls;
      } catch (err) {
        log.warn({ err }, "ai budget: couldn't read a counter");
        return 0;
      }
    },
    charge,
    run: (who, kind, fn) => scope.run({ who, kind }, fn),
    async guard(who, kind, fn) {
      await charge(who, kind);
      return scope.run({ who, kind }, fn);
    },
    async chargeGuestCreation(ip) {
      const day = dayOf(now());
      const total = await store.add(`ip:${ip}:guests`, day, { calls: 1 });
      if (total.calls > settings.guestsPerIp) {
        await store.add(`ip:${ip}:guests`, day, { calls: -1 }).catch(() => undefined);
        const retryAfter = secondsToMidnightUtc(now());
        throw new AiLimitError("ai_limit", GUEST_SIGNUPS_MESSAGE, retryAfter);
      }
    },
    spentToday: () => spent(dayOf(now())),
    record,
    meter: (gemini: Gemini) => meterGemini(gemini, record),
    observe(outcome) {
      const delta = { calls: 1, inputTokens: outcome.inputTokens, outputTokens: outcome.outputTokens, costMicros: Math.round(outcome.costUsd * 1_000_000) };
      store.add(answerKey(outcome.purpose, outcome.failed === null), dayOf(now()), delta).catch((err) => log.warn({ err }, "ai budget: couldn't count an answer"));
    },
    async answers(features, days) {
      const back = Math.min(7, Math.max(1, days));
      const dayList = Array.from({ length: back }, (_, i) => dayOf(new Date(now().getTime() - i * 86_400_000)));
      return Promise.all(
        features.map(async (purpose) => {
          const [ok, failed] = await Promise.all(
            [true, false].map(async (good) => {
              const rows = await Promise.all(dayList.map((d) => store.get(answerKey(purpose, good), d)));
              return rows.reduce((a, r) => ({ calls: a.calls + r.calls, inputTokens: a.inputTokens + r.inputTokens, outputTokens: a.outputTokens + r.outputTokens, costMicros: a.costMicros + r.costMicros }), { ...NO_USAGE });
            }),
          );
          return {
            purpose,
            answers: ok!.calls + failed!.calls,
            failed: failed!.calls,
            inputTokens: ok!.inputTokens + failed!.inputTokens,
            outputTokens: ok!.outputTokens + failed!.outputTokens,
            costMicros: ok!.costMicros + failed!.costMicros,
          };
        }),
      );
    },
    async close() {
      await store.close?.();
    },
  };
}

/** The budget the settings ask for: Redis counters with AI_USAGE_STORE=redis (or LIVE_BUS=redis), else the graph. */
export async function openAiBudget(config: Config, db: GraphClient, log: AiBudgetOptions["log"], store?: UsageStore): Promise<AiBudget> {
  const settings = budgetSettings(config);
  const kind = config.AI_USAGE_STORE ?? (config.LIVE_BUS === "redis" ? "redis" : "graph");
  const chosen = store ?? (kind === "redis" ? await redisUsageStore(config.LIVE_REDIS_URL ?? config.FALKORDB_URL, log) : graphUsageStore(db));
  return createAiBudget({ settings, store: chosen, log });
}
