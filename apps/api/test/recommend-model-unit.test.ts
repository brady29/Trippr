import { describe, expect, it } from "vitest";
import { mulberry32 } from "../src/services/recommend/eval";
import {
  DIMS,
  FEATURES,
  MODEL_TUNING,
  PRIOR,
  buildIndex,
  features,
  fitLogistic,
  predict,
  priorWeights,
  solveSpd,
  trainModel,
  type Opinion,
  type PlaceInfo,
} from "../src/services/recommend/model";
import { auc, replay, simulateGroup, syntheticPlaces } from "../src/services/recommend/replay";
import { unit } from "../src/services/recommend/core";
import { orderDeck } from "../src/services/recommend/deck";
import { opinionsFrom, rankerFor } from "../src/services/recommend/learn";
import type { DeckCandidate } from "../src/repositories/recommend";

/** The learned preference model (services/recommend/model.ts) and its replay evaluation, with no database. */

const v = (...xs: number[]) => unit(Float32Array.from(xs));
const place = (id: string, over: Partial<PlaceInfo> = {}): PlaceInfo => ({
  id,
  category: "museum",
  tags: ["culture"],
  rank: 1,
  catalogue: true,
  planned: false,
  vector: v(1, 0, 0),
  ...over,
});
const opinion = (userId: string, placeId: string, value: 1 | -1, at = "2026-11-01T00:00:00Z", weight = 1): Opinion => ({ userId, placeId, value, weight, at });
const col = (name: (typeof FEATURES)[number]) => FEATURES.indexOf(name);

describe("solveSpd and fitLogistic", () => {
  it("solves a symmetric positive-definite system", () => {
    const A = Float64Array.from([4, 1, 0, 1, 3, 1, 0, 1, 2]);
    const x = solveSpd(A, Float64Array.from([1, 2, 3]), 3);
    const back = [0, 1, 2].map((i) => [0, 1, 2].reduce((s, j) => s + A[i * 3 + j]! * x[j]!, 0));
    back.forEach((b, i) => expect(b).toBeCloseTo([1, 2, 3][i]!, 9));
  });

  it("recovers the weights that generated the data when the pull to the prior is weak", () => {
    const random = mulberry32(3);
    const truth = [0.5, 2, -1.5];
    const rows: Float64Array[] = [];
    const labels: number[] = [];
    for (let i = 0; i < 6000; i++) {
      const x = Float64Array.from([1, random() * 2 - 1, random() * 2 - 1]);
      const z = truth.reduce((s, w, j) => s + w * x[j]!, 0);
      rows.push(x);
      labels.push(random() < 1 / (1 + Math.exp(-z)) ? 1 : 0);
    }
    const w = fitLogistic(rows, labels, rows.map(() => 1), new Float64Array(3), { lambda: 0.01, biasLambda: 0.01 });
    truth.forEach((t, j) => expect(w[j]!).toBeCloseTo(t, 0));
  });

  it("does not diverge on a constant column (a copy of the bias) or on data a feature splits perfectly", () => {
    const rows: Float64Array[] = [];
    const labels: number[] = [];
    for (let i = 0; i < 400; i++) {
      const x = i % 2 ? 1 : -1;
      rows.push(Float64Array.from([1, x, 1, 0])); // column 2 is always 1, column 3 always 0
      labels.push(x > 0 ? 1 : 0); // column 1 separates the classes exactly
    }
    const prior = Float64Array.from([0, 1, 0.5, 0.25]);
    const w = fitLogistic(rows, labels, rows.map(() => 1), prior, { lambda: 4, biasLambda: 0.1 });
    expect(w.every((x) => Number.isFinite(x) && Math.abs(x) < 50)).toBe(true);
    expect(w[1]!).toBeGreaterThan(1); // learned that column 1 matters more than the prior said
    expect([w[2], w[3]]).toEqual([0.5, 0.25]); // the constant columns stay at the prior
  });

  it("stays at the prior with no data, and close to it with little", () => {
    const prior = Float64Array.from([0, 1, -1]);
    expect([...fitLogistic([], [], [], prior)]).toEqual([0, 1, -1]);
    const few = fitLogistic([Float64Array.from([1, 1, 0]), Float64Array.from([1, 0, 1])], [0, 1], [1, 1], prior);
    expect(Math.abs(few[1]! - 1)).toBeLessThan(0.3);
  });
});

describe("features", () => {
  const places = new Map(
    [
      place("shrine", { category: "temple", tags: ["culture"], vector: v(1, 0, 0) }),
      place("shrine2", { category: "temple", tags: ["culture"], vector: v(0.95, 0.1, 0) }),
      place("ramen", { category: "restaurant", tags: ["food"], vector: v(0, 1, 0), rank: 11 }),
      place("tower", { category: "viewpoint", tags: ["nature"], vector: v(0, 0, 1) }),
      place("idea", { catalogue: false, rank: null, vector: null, category: null, tags: [] }),
    ].map((p) => [p.id, p]),
  );

  it("are relative to the member: similarity to what they liked and turned down, in any city", () => {
    const index = buildIndex([opinion("a", "shrine", 1), opinion("a", "ramen", -1)], places);
    const x = features(index, "a", "shrine2");
    expect(x[col("bias")]).toBe(1);
    expect(x[col("meLikedMax")]).toBeGreaterThan(0.9);
    expect(x[col("meLikedMean")]).toBeGreaterThan(0.9);
    expect(x[col("meDislikedMax")]).toBeLessThan(0.2);
    expect(x[col("meCategory")]).toBeCloseTo(1 / 3); // one yes in temples, smoothed: (1 - 0) / (1 + 2)
    expect(features(index, "a", "ramen")[col("meDislikedMax")]).toBe(0); // its own no is left out
    // Another member who said nothing has none of it.
    expect(features(index, "b", "shrine2")[col("meLikedMax")]).toBe(0);
  });

  it("never see the label of the row they describe", () => {
    const opinions = [opinion("a", "shrine", 1), opinion("a", "tower", -1), opinion("b", "shrine2", 1)];
    const withIt = features(buildIndex(opinions, places), "a", "shrine");
    const without = features(buildIndex(opinions.filter((o) => !(o.userId === "a" && o.placeId === "shrine")), places), "a", "shrine");
    for (const name of ["meLikedMax", "meLikedMean", "meDislikedMax", "groupLiked", "meCategory", "groupCategory", "meTag"] as const) {
      expect(withIt[col(name)], name).toBeCloseTo(without[col(name)]!, 6);
    }
  });

  it("count the others' votes on the place, not the member's own", () => {
    const index = buildIndex([opinion("a", "tower", 1), opinion("b", "tower", 1), opinion("c", "tower", -1), opinion("c", "shrine", 1)], places);
    expect(features(index, "a", "tower")[col("othersVote")]).toBeCloseTo(0); // b yes, c no, over 2 others
    expect(features(index, "c", "tower")[col("othersVote")]).toBeCloseTo(1); // a and b yes
  });

  it("mark the group's own ideas, places without a vector and the catalogue's ranking", () => {
    const index = buildIndex([], places);
    const idea = features(index, "a", "idea");
    expect([idea[col("ownIdea")], idea[col("noVector")], idea[col("rank")]]).toEqual([1, 1, 0]);
    expect(features(index, "a", "shrine")[col("rank")]).toBe(1);
    expect(features(index, "a", "ramen")[col("rank")]).toBeCloseTo(0.5);
  });

  it("with no opinions at all, rank by the catalogue like the rules' cold start", () => {
    const model = trainModel(buildIndex([], places));
    expect(model.fitted).toBe(false);
    expect(predict(model, features(buildIndex([], places), "a", "shrine"))).toBeGreaterThan(predict(model, features(buildIndex([], places), "a", "ramen")));
  });
});

describe("trainModel", () => {
  const places = syntheticPlaces({ cities: 3, perCity: 40, categories: 6, dims: 16, spread: 1, seed: 11 });
  const byId = new Map(places.map((p) => [p.id, p]));

  it("is the prior until there are a few yes and a few no", () => {
    const index = buildIndex([opinion("a", places[0]!.id, 1), opinion("a", places[1]!.id, 1), opinion("a", places[2]!.id, -1)], byId);
    const model = trainModel(index);
    expect(model).toMatchObject({ fitted: false, examples: 3, positives: 2, members: 1 });
    expect([...model.weights]).toEqual(FEATURES.map((f) => PRIOR[f]));
  });

  it("gives the same weights whatever order the opinions come in", () => {
    const { opinions } = simulateGroup(places, { sessions: 4, seed: 5 });
    const a = trainModel(buildIndex(opinions, byId));
    const b = trainModel(buildIndex([...opinions].reverse(), byId));
    expect(a.fitted).toBe(true);
    expect([...a.weights]).toEqual([...b.weights]);
    expect(a.weights).toHaveLength(DIMS);
  });

  it("counts a member's latest opinion on a place once, and a must do more than a yes", () => {
    const p = places[0]!.id;
    const index = buildIndex([opinion("a", p, -1, "2026-11-01T00:00:00Z"), opinion("a", p, 1, "2026-11-02T00:00:00Z", MODEL_TUNING.mustWeight)], byId);
    expect(index.members.get("a")!.on.get(p)).toMatchObject({ value: 1, weight: 2 });
    expect(index.opinionsOn.get(p)).toHaveLength(1);
  });
});

describe("replay", () => {
  it("computes AUC with ties", () => {
    expect(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBeCloseTo(0.75);
    expect(auc([0.5, 0.5], [0, 1])).toBeCloseTo(0.5);
    expect(auc([0.1, 0.2], [1, 1])).toBeNull();
  });

  it("on simulated groups, the learned model predicts the next swipes better than the rules and the catalogue, and is better calibrated than its starting weights", () => {
    const places = syntheticPlaces({ cities: 4, perCity: 50, categories: 8, dims: 24, spread: 1.2, seed: 7 });
    const { opinions, truth } = simulateGroup(places, { seed: 1, sessions: 8 });
    const report = replay(opinions, places, { truth });
    const row = (name: string) => report.rows.find((r) => r.method === name)!;
    expect(report.finalFitted).toBe(true);
    expect(row("learned model").auc!).toBeGreaterThan(row("rules (shipped before)").auc!);
    expect(row("learned model").auc!).toBeGreaterThan(row("catalogue rank").auc!);
    expect(row("learned model").logLoss!).toBeLessThan(row("starting weights, no learning").logLoss!);
    expect(row("learned model").topKTrueYes!).toBeGreaterThan(row("rules (shipped before)").topKTrueYes!);
    // The same input gives the same report.
    expect(replay(opinions, places, { truth })).toEqual(report);
  });

  it("starts from weights where similarity to liked places pulls up and to turned-down places pulls down", () => {
    const w = priorWeights();
    expect(w[col("meLikedMax")]).toBeGreaterThan(0);
    expect(w[col("meDislikedMax")]).toBeLessThan(0);
  });
});

describe("orderDeck", () => {
  const cand = (id: string, over: Partial<DeckCandidate> = {}): DeckCandidate => ({
    id, title: id, cityCode: "TYO", catalogue: true, category: "museum", rank: 1, score: 0.5, tags: [], votes: 0, ...over,
  });

  it("keeps the rules' order: net votes, own ideas, catalogue score", () => {
    const picks = orderDeck({
      candidates: [cand("low", { score: 0.1 }), cand("voted", { votes: 2 }), cand("idea", { catalogue: false, score: null }), cand("high", { score: 0.9 })],
      userId: "a", ranker: "rules", skipped: new Set(), limit: 10,
    });
    expect(picks.map((p) => p.id)).toEqual(["voted", "idea", "high", "low"]);
    expect(picks.every((p) => p.source === "rules" && p.score === null)).toBe(true);
  });

  it("puts the likeliest yes first, explores every fifth card, breaks long runs of one category and sends skips to the back", () => {
    const places = new Map<string, PlaceInfo>();
    const candidates: DeckCandidate[] = [];
    // Museums near what member a liked, temples far from it, and one park nobody has a view on.
    places.set("liked", place("liked", { vector: v(1, 0, 0), category: "museum" }));
    for (let i = 0; i < 6; i++) {
      places.set(`m${i}`, place(`m${i}`, { vector: v(1, 0.05 * i, 0), category: "museum", rank: i + 1 }));
      candidates.push(cand(`m${i}`, { category: "museum", rank: i + 1 }));
    }
    for (let i = 0; i < 3; i++) {
      places.set(`t${i}`, place(`t${i}`, { vector: v(0, 1, 0.1 * i), category: "temple", rank: i + 1 }));
      candidates.push(cand(`t${i}`, { category: "temple", rank: i + 1 }));
    }
    places.set("park", place("park", { vector: v(0, 0, 1), category: "park" }));
    candidates.push(cand("park", { category: "park" }));
    const index = buildIndex([opinion("a", "liked", 1)], places);
    const model = { weights: priorWeights() };
    const picks = orderDeck({ candidates, userId: "a", ranker: "model", model, index, skipped: new Set(["m0"]), limit: 20 });
    const ids = picks.map((p) => p.id);
    expect(ids[0]).toBe("m1"); // m0 was skipped
    expect(ids.at(-1)).toBe("m0");
    expect(picks[4]!.source).toBe("explore");
    expect(["temple", "park"]).toContain(places.get(picks[4]!.id)!.category);
    // Never three museums in a row while something else is left.
    const cats = ids.map((id) => places.get(id)!.category);
    const firstNonMuseumLeft = (i: number) => cats.slice(i).some((c) => c !== "museum");
    for (let i = 2; i < cats.length; i++) if (firstNonMuseumLeft(i)) expect(cats.slice(i - 2, i + 1).every((c) => c === "museum")).toBe(false);
    expect(new Set(ids).size).toBe(candidates.length);
    expect(orderDeck({ candidates, userId: "a", ranker: "model", model, index, skipped: new Set(["m0"]), limit: 20 })).toEqual(picks);
  });
});

describe("learn helpers", () => {
  it("gives each member one ranker for good in ab mode, about half each", () => {
    const ids = Array.from({ length: 400 }, (_, i) => `user-${i}`);
    const model = ids.filter((id) => rankerFor(id, "ab") === "model").length;
    expect(model).toBeGreaterThan(150);
    expect(model).toBeLessThan(250);
    expect(rankerFor("x", "ab")).toBe(rankerFor("x", "ab"));
    expect(rankerFor("x", "rules")).toBe("rules");
    expect(rankerFor("x", "model")).toBe("model");
  });

  it("turns votes into opinions, a must do into a heavier yes", () => {
    const opinions = opinionsFrom(
      [{ id: "p", catalogue: true, category: "museum", rank: 1, tags: [], planCount: 0, votes: [{ userId: "a", value: 1, at: "t1" }, { userId: "b", value: -1, at: "t2" }] }],
      [{ userId: "a", activityId: "p", dir: "must" }, { userId: "b", activityId: "p", dir: "must" }],
    );
    expect(opinions).toEqual([
      { userId: "a", placeId: "p", value: 1, weight: MODEL_TUNING.mustWeight, at: "t1" },
      { userId: "b", placeId: "p", value: -1, weight: 1, at: "t2" },
    ]);
  });
});
