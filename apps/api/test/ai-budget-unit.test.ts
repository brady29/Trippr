/**
 * The AI budget on its own, with counters in memory and a stub Gemini: the price and token math, per-person
 * allowances for members and guests, the global budget's 80% and 100% steps, guests per address, and the meter
 * that credits each Gemini call to whoever it was for.
 */
import type { GenerateContentParameters, GenerateContentResponse } from "@google/genai";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import {
  AiLimitError,
  budgetSettings,
  budgetState,
  costUsd,
  createAiBudget,
  memoryUsageStore,
  DEFAULT_PRICES,
  parsePrices,
  priceFor,
  secondsToMidnightUtc,
  tokensOf,
  type AiBudgetSettings,
} from "../src/services/ai-budget";
import type { Gemini } from "../src/ai/gemini";
import { createModel } from "../src/ai";
import { createScriptedAdapter } from "../src/ai/scripted";
import { featureUsage } from "../src/routes/data";

const settings = (over: Partial<AiBudgetSettings> = {}): AiBudgetSettings => ({
  member: { agent: 3, setup: 1, read: 2, camera: 2 },
  guest: { agent: 1, setup: 1, read: 1, camera: 1 },
  guestsPerIp: 2,
  dailyBudgetUsd: 1,
  prices: { "*": { input: 1, output: 10 }, cheap: { input: 0.1, output: 0.4 } },
  ...over,
});

function logs() {
  const lines: { level: string; obj: unknown; msg?: string }[] = [];
  const at = (level: string) => (obj: unknown, msg?: string) => void lines.push({ level, obj, msg });
  return { lines, log: { info: at("info"), warn: at("warn"), error: at("error") } };
}

const rejected = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AiLimitError) return e;
    throw e;
  }
  throw new Error("expected a 429");
};

describe("the math", () => {
  it("prices calls per model, with a fallback", () => {
    const prices = parsePrices('{"gemini-4-neon": {"input": 0.5, "output": 4}}');
    expect(priceFor(prices, "gemini-4-neon")).toEqual({ input: 0.5, output: 4 });
    expect(priceFor(prices, "something-else")).toEqual({ input: 0.3, output: 2.5 });
    expect(parsePrices(undefined)).toEqual(DEFAULT_PRICES);
    expect(parsePrices(undefined)["*"]).toEqual({ input: 0.3, output: 2.5 });
    expect(parsePrices(undefined)["claude-opus-5-5"]).toEqual({ input: 4, output: 20 });
    expect(() => parsePrices("{nope")).toThrow(/valid JSON/);
    expect(() => parsePrices('{"m": {"input": "1"}}')).toThrow(/numeric/);
  });

  it("counts tool results as input and thinking as output", () => {
    const usage = tokensOf({ promptTokenCount: 1000, toolUsePromptTokenCount: 200, candidatesTokenCount: 300, thoughtsTokenCount: 700, cachedContentTokenCount: 50 });
    expect(usage).toEqual({ inputTokens: 1200, outputTokens: 1000, cachedTokens: 50 });
    expect(tokensOf(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, cachedTokens: 0 });
    // 1.2k input at $0.30/M and 1k output at $2.50/M.
    expect(costUsd(usage, { input: 0.3, output: 2.5 })).toBeCloseTo(0.00286, 8);
  });

  it("pauses guests from 80% of the budget and leaves only members from 100%", () => {
    expect(budgetState(0, 15)).toBe("ok");
    expect(budgetState(11.99, 15)).toBe("ok");
    expect(budgetState(12, 15)).toBe("guests_paused");
    expect(budgetState(15, 15)).toBe("members_only");
    expect(budgetState(0, 0)).toBe("members_only");
  });

  it("resets at midnight UTC", () => {
    expect(secondsToMidnightUtc(new Date("2026-12-15T23:59:00Z"))).toBe(60);
    expect(secondsToMidnightUtc(new Date("2026-12-15T00:00:00Z"))).toBe(86_400);
  });

  it("reads its limits from the settings, with ASSISTANT_DAILY_LIMIT as the old name for agent turns", () => {
    const base = { APP_JWT_SECRET: "x".repeat(32) };
    const defaults = budgetSettings(loadConfig(base));
    expect(defaults.member).toEqual({ agent: 60, setup: 6, read: 40, camera: 40 });
    expect(defaults.guest).toEqual({ agent: 15, setup: 2, read: 5, camera: 10 });
    expect(defaults).toMatchObject({ guestsPerIp: 3, dailyBudgetUsd: 15 });
    expect(budgetSettings(loadConfig({ ...base, ASSISTANT_DAILY_LIMIT: "30" })).member.agent).toBe(30);
    expect(budgetSettings(loadConfig({ ...base, ASSISTANT_DAILY_LIMIT: "30", AI_MEMBER_AGENT_TURNS: "80" })).member.agent).toBe(80);
    expect(budgetSettings(loadConfig({ ...base, ASSISTANT_DAILY_LIMIT: "" })).member.agent).toBe(60);
  });
});

describe("allowances", () => {
  const member = { id: "u1" };
  const guest = { id: "guest_1", guest: true };

  it("counts each kind per person and day, and refuses past the limit without counting the refusal", async () => {
    let now = new Date("2026-12-15T10:00:00Z");
    const budget = createAiBudget({ settings: settings(), store: memoryUsageStore(), log: logs().log, now: () => now });
    for (let i = 0; i < 3; i++) await budget.charge(member, "agent");
    const err = await rejected(budget.charge(member, "agent"));
    expect(err).toMatchObject({ status: 429, code: "ai_limit", details: { kind: "agent", limit: 3, retryAfter: 50_400 } });
    expect(err.message).toBe("You've asked 3 questions today, which is the daily limit. Ask again tomorrow.");
    expect(await budget.used(member, "agent")).toBe(3);
    // Other kinds and other people have their own.
    await budget.charge(member, "read");
    await budget.charge({ id: "u2" }, "agent");
    // A new day starts again.
    now = new Date("2026-12-16T00:00:01Z");
    expect(await budget.used(member, "agent")).toBe(0);
    await budget.charge(member, "agent");
  });

  it("gives guests their own, smaller limits", async () => {
    const budget = createAiBudget({ settings: settings(), store: memoryUsageStore(), log: logs().log });
    expect(budget.limit(guest, "agent")).toBe(1);
    expect(budget.limit(member, "agent")).toBe(3);
    await budget.charge(guest, "agent");
    expect((await rejected(budget.charge(guest, "agent"))).code).toBe("ai_limit");
  });

  it("limits new guests per address", async () => {
    const budget = createAiBudget({ settings: settings(), store: memoryUsageStore(), log: logs().log });
    await budget.chargeGuestCreation("203.0.113.9");
    await budget.chargeGuestCreation("203.0.113.9");
    const err = await rejected(budget.chargeGuestCreation("203.0.113.9"));
    expect(err).toMatchObject({ code: "ai_limit", message: "Too many guest trips from here today. Sign in to keep going." });
    await budget.chargeGuestCreation("198.51.100.1");
  });

  it("guards a call: charges, then credits its Gemini calls to the caller", async () => {
    const budget = createAiBudget({ settings: settings(), store: memoryUsageStore(), log: logs().log });
    expect(await budget.guard(member, "setup", async () => "planned")).toBe("planned");
    await expect(budget.guard(member, "setup", async () => "again")).rejects.toMatchObject({ code: "ai_limit" });
  });
});

/** A Gemini whose calls report `usage` tokens. */
function stubGemini(usage: { promptTokenCount: number; candidatesTokenCount: number }) {
  const sent: string[] = [];
  const gemini = {
    backend: "developer",
    client: {
      models: {
        async generateContent(params: GenerateContentParameters) {
          sent.push(params.model);
          return { usageMetadata: usage, candidates: [] } as unknown as GenerateContentResponse;
        },
        async generateContentStream(params: GenerateContentParameters) {
          sent.push(params.model);
          return (async function* () {
            yield { candidates: [{ content: { parts: [{ text: "Hel" }] } }], usageMetadata: { promptTokenCount: usage.promptTokenCount } } as unknown as GenerateContentResponse;
            yield { candidates: [{ content: { parts: [{ text: "lo" }] } }], usageMetadata: usage } as unknown as GenerateContentResponse;
          })();
        },
        other: () => "passed through",
      },
      version: "v1",
    },
  } as unknown as Gemini;
  return { gemini, sent };
}

describe("the meter and the global budget", () => {
  it("records each call's tokens and cost for whoever it ran for, with one log line", async () => {
    const { lines, log } = logs();
    const store = memoryUsageStore();
    const budget = createAiBudget({ settings: settings({ dailyBudgetUsd: 100 }), store, log, now: () => new Date("2026-12-15T10:00:00Z") });
    const { gemini, sent } = stubGemini({ promptTokenCount: 10_000, candidatesTokenCount: 1_000 });
    const metered = budget.meter(gemini);
    // Everything that isn't a call passes through untouched.
    expect(metered.backend).toBe("developer");
    expect((metered.client as unknown as { version: string }).version).toBe("v1");
    expect((metered.client.models as unknown as { other(): string }).other()).toBe("passed through");

    await budget.run({ id: "u1" }, "read", () => metered.client.models.generateContent({ model: "cheap", contents: "hi" }));
    const chunks: string[] = [];
    await budget.run({ id: "u1" }, "agent", async () => {
      for await (const c of await metered.client.models.generateContentStream({ model: "gemini-x", contents: "hi" })) chunks.push(c.candidates![0]!.content!.parts![0]!.text!);
    });
    // Outside any run: counted for Gadaboo, not for a person.
    await metered.client.models.generateContent({ model: "cheap", contents: "hi" });
    expect(sent).toEqual(["cheap", "gemini-x", "cheap"]);
    expect(chunks).toEqual(["Hel", "lo"]);

    const calls = lines.filter((l) => l.msg === "ai call").map((l) => (l.obj as { ai: Record<string, unknown> }).ai);
    expect(calls).toEqual([
      { model: "cheap", kind: "read", userId: "u1", guest: false, inputTokens: 10_000, outputTokens: 1_000, cachedTokens: 0, costUsd: 0.0014 },
      // The stream's last chunk has the totals: 10k in at $1/M and 1k out at $10/M.
      { model: "gemini-x", kind: "agent", userId: "u1", guest: false, inputTokens: 10_000, outputTokens: 1_000, cachedTokens: 0, costUsd: 0.02 },
      { model: "cheap", kind: null, userId: null, guest: false, inputTokens: 10_000, outputTokens: 1_000, cachedTokens: 0, costUsd: 0.0014 },
    ]);
    expect(await budget.spentToday()).toBeCloseTo(0.0228, 8);
    expect(await store.get("user:u1", "2026-12-15")).toEqual({ calls: 2, inputTokens: 20_000, outputTokens: 2_000, costMicros: 21_400 });
  });

  it("pauses guests past 80%, then everyone but members past 100%, and says so in the logs once", async () => {
    const { lines, log } = logs();
    const budget = createAiBudget({ settings: settings({ dailyBudgetUsd: 0.05 }), store: memoryUsageStore(), log });
    // Each call costs $0.02 (10k in at $1/M, 1k out at $10/M).
    const metered = budget.meter(stubGemini({ promptTokenCount: 10_000, candidatesTokenCount: 1_000 }).gemini);
    const call = () => metered.client.models.generateContent({ model: "gemini-x", contents: "hi" });
    const guest = { id: "guest_1", guest: true };

    await call();
    await budget.charge(guest, "agent");
    await call(); // $0.04: 80%
    expect(await rejected(budget.charge(guest, "camera"))).toMatchObject({ code: "ai_busy", message: "Gadaboo is busy, sign in to keep going." });
    await budget.charge(null, "read");
    await budget.charge({ id: "u1" }, "read");
    await call(); // $0.06: past 100%
    await call();
    expect(await rejected(budget.charge(null, "read"))).toMatchObject({ code: "ai_busy", message: "Gadaboo is busy right now. Try again tomorrow." });
    await budget.charge({ id: "u1" }, "read");

    expect(lines.filter((l) => l.level === "warn").map((l) => l.msg)).toEqual(["ai budget: 80% of today's budget is spent; guests are paused"]);
    expect(lines.filter((l) => l.level === "error").map((l) => l.msg)).toEqual(["ai budget: today's budget is spent; only members can use AI"]);
  });

  it("keeps working when the counters can't be reached", async () => {
    const { lines, log } = logs();
    const broken = { add: async () => Promise.reject(new Error("down")), get: async () => Promise.reject(new Error("down")) };
    const budget = createAiBudget({ settings: settings(), store: broken, log });
    await budget.charge({ id: "u1" }, "agent");
    expect(await budget.used({ id: "u1" }, "agent")).toBe(0);
    await budget.record("gemini-x", { inputTokens: 1, outputTokens: 0, cachedTokens: 0 });
    expect(lines.some((l) => l.msg === "ai budget: couldn't record a call")).toBe(true);
  });
});

describe("answers per feature (the Data page's AI in use)", () => {
  it("tallies each answer's calls and cost, counts how it ended, and sums the last days", async () => {
    let now = new Date("2026-12-15T10:00:00Z");
    const budget = createAiBudget({ settings: settings(), store: memoryUsageStore(), log: logs().log, now: () => now });
    const adapter = createScriptedAdapter();
    const model = createModel(adapter, { observe: budget.observe });
    // Each round reports a call to the budget, as the Gemini meter and the Claude adapter do.
    const step = (text: string) => async () => {
      await budget.record("gemini-4-neon", { inputTokens: 1000, outputTokens: 100, cachedTokens: 0 });
      return { text };
    };
    adapter.script("planner", [step("one"), step("two")]);
    await model.answer({ purpose: "planner", instructions: ["x"], input: "y", output: "text" });
    now = new Date("2026-12-16T10:00:00Z");
    await model.answer({ purpose: "planner", instructions: ["x"], input: "y", output: "text" });
    adapter.script("planner", [{ fail: "busy" }]);
    await expect(model.answer({ purpose: "planner", instructions: ["x"], input: "y", output: "text" })).rejects.toMatchObject({ reason: "busy" });
    await new Promise((r) => setTimeout(r, 0));

    const [planner, inbox] = await budget.answers(["planner", "inbox"], 7);
    expect(planner).toMatchObject({ purpose: "planner", answers: 3, failed: 1, inputTokens: 2000, outputTokens: 200 });
    // Two calls of 1000 in and 100 out, at the settings' price for the model.
    const perCall = costUsd({ inputTokens: 1000, outputTokens: 100 }, priceFor(settings().prices, "gemini-4-neon"));
    expect(planner!.costMicros).toBe(2 * Math.round(perCall * 1_000_000));
    expect(inbox).toMatchObject({ answers: 0, failed: 0 });
    // Only today, then.
    expect((await budget.answers(["planner"], 1))[0]).toMatchObject({ answers: 2, failed: 1 });
    expect(featureUsage(planner!)).toEqual({
      feature: "planner",
      answers: 3,
      failed: 1,
      successRate: 0.667,
      avgCostUsd: Math.round(((2 * perCall) / 3) * 1e6) / 1e6,
      avgInputTokens: 667,
      avgOutputTokens: 67,
    });
  });
});
