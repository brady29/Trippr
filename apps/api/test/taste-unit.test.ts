import { describe, expect, it } from "vitest";
import type { Taste } from "@gadaboo/contracts";
import type { CityActivity } from "../src/repositories/recommend";
import type { PairCandidate } from "../src/repositories/taste";
import { TUNING, mergeTags, quizTags, suggestForCity, unit, withQuizSignals, type QuizTaste } from "../src/services/recommend/core";
import { whatTheGroupDid } from "../src/services/recommend/explain";
import { guestMayCall, guestsOpen } from "../src/services/guests/access";
import { verifyTurnstile } from "../src/services/guests/turnstile";
import { pickPairs, PAIR_TEMPLATES, seedOf } from "../src/services/taste/pairs";
import { cleanPersona, personaPrompt } from "../src/services/taste/persona";
import { parseTaste, publicTaste } from "../src/services/taste/profile";
import { askerTasteText, groupTasteText, plannerWhoIsGoing } from "../src/services/taste/prompt";

// No database here: the quiz's effect on the recommender, the pairs, the prompt text and the guest checks are pure.

const row = (id: string, over: Partial<CityActivity> = {}): CityActivity => ({
  id,
  title: id,
  catalogue: true,
  listed: true,
  category: "museum",
  rank: 10,
  score: 3,
  bestTime: null,
  indoor: null,
  votes: [],
  planCount: 0,
  commentCount: 0,
  tags: ["culture"],
  ...over,
});

/** [temples, food, parks, nightlife] */
const V: Record<string, Float32Array> = {
  temple: unit([1, 0, 0, 0]),
  templeElsewhere: unit([0.95, 0.05, 0, 0]),
  ramen: unit([0, 1, 0, 0]),
  ramenElsewhere: unit([0.05, 0.95, 0, 0]),
  park: unit([0, 0, 1, 0]),
  bar: unit([0, 0, 0, 1]),
};
const vectorOf = (id: string) => V[id] ?? null;

const taste = (over: Partial<Taste> = {}): Taste => ({
  pace: "balanced",
  tags: ["food", "nightlife"],
  likes: [],
  dislikes: [],
  diet: ["no_pork"],
  allergies: "peanuts",
  adventurousEating: "anything",
  splurge: ["food"],
  save: ["stays"],
  tone: "short",
  persona: "Night-market hunter",
  personaBy: "gadaboo",
  skipped: false,
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

describe("quiz signals in the recommender", () => {
  const quiz: QuizTaste[] = [{ userId: "m1", tags: ["food"], likes: [{ id: "ramenElsewhere", title: "Ramen alley", category: "street_food", tags: ["food"] }] }];

  it("a quiz pick from another city becomes a liked place with less weight than a vote", () => {
    const signals = withQuizSignals([], quiz, vectorOf);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ id: "ramenElsewhere", quizBy: ["m1"], voters: 0 });
    expect(signals[0]!.weight).toBeCloseTo(TUNING.quizLikeWeight);
  });

  it("with only quizzes, the city's suggestions follow the kind of place they picked", () => {
    const rows = [row("temple", { rank: 1, category: "temple_shrine" }), row("park", { rank: 2 }), row("bar", { rank: 3 }), row("ramen", { rank: 9, category: "street_food", tags: ["food"] })];
    const plain = suggestForCity({ cityName: "Kyoto", rows, otherTags: [], vectorOf, userId: "m1", limit: 2 });
    expect(plain.basis).toBe("catalogue_rank");
    const out = suggestForCity({ cityName: "Kyoto", rows, otherTags: [], vectorOf, userId: "m1", limit: 2, quiz });
    expect(out.basis).toBe("group_taste");
    expect(out.picks[0]!.row.id).toBe("ramen");
    expect(out.picks[0]!.reason.text).toContain("you picked in the taste quiz");
  });

  it("quiz interests lean the cold start without any vectors", () => {
    const rows = [row("a", { rank: 1, category: "museum", tags: [] }), row("b", { rank: 4, category: "street_food", tags: [] })];
    const out = suggestForCity({ cityName: "Osaka", rows, otherTags: [], vectorOf: () => null, userId: "m1", limit: 1, quiz: [{ userId: "m2", tags: ["food"], likes: [] }] });
    expect(out.basis).toBe("tag_preferences");
    expect(out.picks[0]!.row.id).toBe("b");
    expect(out.picks[0]!.reason.text).toContain("your group likes food");
  });

  it("tags from votes and the quiz add up", () => {
    expect(mergeTags([{ tag: "food", weight: 2 }], quizTags([{ userId: "a", tags: ["food", "art"], likes: [] }]))).toEqual([
      { tag: "food", weight: 3, byCategory: true },
      { tag: "art", weight: 1, byCategory: true },
    ]);
  });

  it("says who picked a place in the quiz", () => {
    const base = { id: "x", title: "X", category: null, tags: [], weight: 1, voters: 0, downVoters: 0, votedBy: [], planned: false, comments: 0, vector: null };
    expect(whatTheGroupDid({ ...base, quizBy: ["me"] }, "me")).toBe("you picked in the taste quiz");
    expect(whatTheGroupDid({ ...base, quizBy: ["them"] }, "me")).toBe("one of you picked in the taste quiz");
    expect(whatTheGroupDid({ ...base, quizBy: ["a", "b"] }, "me")).toBe("2 of you picked in the taste quiz");
  });
});

describe("this or that pairs", () => {
  const c = (id: string, category: string, cityCode: string, rank = 1, hasQid = true): PairCandidate => ({ id, title: id, category, rank, cityCode, cityName: cityCode, hasQid });
  const candidates = [
    c("kyo-temple", "temple_shrine", "KYO"),
    c("kyo-market", "market", "KYO"),
    c("tyo-temple", "temple_shrine", "TYO"),
    c("tyo-food", "street_food", "TYO"),
    c("kyo-hike", "hike", "KYO", 3),
    c("kyo-spa", "onsen_spa", "KYO", 2),
    c("tyo-museum", "museum", "TYO"),
    c("tyo-bar", "bar", "TYO"),
    c("lis-view", "viewpoint", "LIS"),
    c("tyo-shop", "shopping", "TYO"),
  ];

  it("pairs places of one city, uses each place once and follows the templates' order", () => {
    const pairs = pickPairs(candidates, 0);
    expect(pairs.map((p) => p.question)).toEqual(["A temple or a night market", "A hike or a spa", "A museum or a night out", "A view or the shops"]);
    const ids = pairs.flatMap((p) => [p.a.id, p.b.id]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(pairs[0]!.a.cityCode).toBe(pairs[0]!.b.cityCode);
    expect(pickPairs(candidates, 0)).toEqual(pairs);
  });

  it("never offers more than six and has spare templates", () => {
    expect(PAIR_TEMPLATES.length).toBeGreaterThan(6);
    expect(pickPairs([], 1)).toEqual([]);
    expect(seedOf("guest_a")).toBe(seedOf("guest_a"));
  });
});

describe("taste text and privacy", () => {
  const people = [
    { id: "me", name: "Ana", taste: taste() },
    { id: "bo", name: "Bo", taste: taste({ persona: "Temple fan", tags: ["culture"], diet: ["vegetarian"], allergies: "shellfish", tone: null }) },
    { id: "cy", name: "Cy", taste: null },
  ];

  it("the asker's own diet and allergies reach the agent, the others' food notes don't", () => {
    const text = askerTasteText(people, "me");
    expect(text).toContain("allergies: peanuts");
    expect(text).toContain("no pork");
    expect(text).toContain("short and direct");
    expect(text).toContain("Bo (\"Temple fan\"");
    expect(text).not.toContain("shellfish");
    expect(text).not.toContain("vegetarian");
    expect(text).not.toMatch(/[—–]/);
  });

  it("the group helper gives everyone's food notes for choosing food", () => {
    const text = groupTasteText(people);
    expect(text).toContain("shellfish");
    expect(text).toContain("peanuts");
    expect(text).not.toContain("Cy");
    expect(groupTasteText([{ id: "x", name: "X", taste: null }])).toBe("");
  });

  it("the planner hears persona, pace, interests and diet but never allergies", () => {
    const group = plannerWhoIsGoing(people);
    expect(group).toHaveLength(2);
    expect(JSON.stringify(group)).not.toContain("peanuts");
    expect(group[0]).toMatchObject({ name: "Ana", persona: "Night-market hunter", interests: ["Food", "Nightlife"] });
  });

  it("other members see the persona, interests and pace only", () => {
    expect(publicTaste(people[0]!)).toEqual({ id: "me", name: "Ana", persona: "Night-market hunter", tags: ["food", "nightlife"], pace: "balanced" });
    expect(publicTaste({ id: "s", name: "S", taste: taste({ skipped: true }) })).toEqual({ id: "s", name: "S", persona: null, tags: [], pace: null });
  });

  it("a stored quiz that can't be read is treated as none", () => {
    expect(parseTaste("not json")).toBeNull();
    expect(parseTaste(JSON.stringify({ tags: ["not-an-interest"] }))).toBeNull();
    expect(parseTaste(JSON.stringify(taste()))?.persona).toBe("Night-market hunter");
  });
});

describe("persona line", () => {
  it("is tidied to one short line without quotes or dashes", () => {
    expect(cleanPersona('"Night-market hunter — rather walk than queue."\nExtra')).toBe("Night-market hunter, rather walk than queue");
    expect(cleanPersona("  ")).toBeNull();
    expect(cleanPersona("x".repeat(300))!.length).toBeLessThanOrEqual(120);
  });

  it("the model's prompt never carries food notes", () => {
    const prompt = personaPrompt({ pace: "packed", tags: ["food"], picked: [{ title: "Nishiki Market", category: "market" }], passed: [], splurge: ["food"], save: [] });
    expect(prompt).toContain("Nishiki Market");
    expect(prompt).not.toMatch(/allerg|diet|pork/i);
  });
});

describe("guest checks", () => {
  it("blocks the account-only routes", () => {
    expect(guestMayCall("POST", "/trips/:id/invites")).toBe(false);
    expect(guestMayCall("get", "/trips/:id/calendar")).toBe(false);
    expect(guestMayCall("POST", "/trips/:id/telegram/code")).toBe(false);
    expect(guestMayCall("POST", "/routes/:id/share")).toBe(false);
    expect(guestMayCall("DELETE", "/routes/:id/share")).toBe(false);
    expect(guestMayCall("GET", "/routes/:id/share")).toBe(true);
    expect(guestMayCall("POST", "/trips")).toBe(true);
    expect(guestMayCall("PUT", "/me/taste")).toBe(true);
  });

  it("guests are open in development and need Turnstile in production", () => {
    expect(guestsOpen({ GUESTS: undefined, NODE_ENV: "development", TURNSTILE_SECRET: undefined })).toBe(true);
    expect(guestsOpen({ GUESTS: undefined, NODE_ENV: "production", TURNSTILE_SECRET: undefined })).toBe(false);
    expect(guestsOpen({ GUESTS: undefined, NODE_ENV: "production", TURNSTILE_SECRET: "s" })).toBe(true);
    expect(guestsOpen({ GUESTS: "off", NODE_ENV: "development", TURNSTILE_SECRET: "s" })).toBe(false);
  });

  it("checks a Turnstile token with Cloudflare only when a secret is set", async () => {
    const config = { TURNSTILE_SECRET: "secret", TURNSTILE_VERIFY_URL: "https://turnstile.test/siteverify" };
    let sent: string | null = null;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent = String(init.body);
      return new Response(JSON.stringify({ success: !sent.includes("bad"), "error-codes": [] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await verifyTurnstile({ ...config, TURNSTILE_SECRET: undefined }, undefined, "1.2.3.4", fetchImpl)).toEqual({ ok: true, errors: [] });
    expect((await verifyTurnstile(config, undefined, "1.2.3.4", fetchImpl)).ok).toBe(false);
    expect((await verifyTurnstile(config, "good", "1.2.3.4", fetchImpl)).ok).toBe(true);
    expect(sent).toContain("remoteip=1.2.3.4");
    expect((await verifyTurnstile(config, "bad", "1.2.3.4", fetchImpl)).ok).toBe(false);
  });
});
