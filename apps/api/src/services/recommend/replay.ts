import { prior } from "../search/ranking";
import { dot, unit } from "./core";
import { mulberry32 } from "./eval";
import {
  MODEL_TUNING,
  buildIndex,
  features,
  predict,
  priorWeights,
  rankScore,
  trainModel,
  namedWeights,
  type Feature,
  type ModelTuning,
  type Opinion,
  type PlaceInfo,
} from "./model";

/**
 * Does the learned model predict the next swipe better than the rules? The replay walks a trip's opinions in time order:
 * at each checkpoint it fits the model on everything said so far and scores the next block of opinions, which it has not
 * seen. The same features and the same fit run in the API, so what it measures is what the app does.
 *
 * Two sources of opinions:
 *  - a real trip, read from a database export (`pnpm eval:recommend --replay export.json`): the honest test, and the only one
 *    that says anything about real people;
 *  - simulated groups (`--simulate`): members with a hidden taste swipe through the catalogue. It shows the model learns what
 *    is learnable and catches regressions; the hidden taste is made from the same vectors the model reads, so it flatters
 *    any vector method and says nothing about whether real groups behave like this.
 */

export interface ReplayPlace extends PlaceInfo {
  city: string;
}

export interface ReplayOptions {
  /** Opinions seen before the first prediction. */
  warmup: number;
  /** Opinions predicted per checkpoint (the model is refitted between blocks). */
  block: number;
  tuning: ModelTuning;
  /** Measure each method's top-k of the cards a member had not swiped yet against the hidden truth (simulation only). */
  truth?: (userId: string, placeId: string) => number;
  k: number;
}

export const DEFAULT_REPLAY: ReplayOptions = { warmup: 30, block: 25, tuning: { ...MODEL_TUNING }, k: 10 };

type Scorer = (ctx: Checkpoint, userId: string, placeId: string) => number;

interface Checkpoint {
  index: ReturnType<typeof buildIndex>;
  model: ReturnType<typeof trainModel>;
  rules: Map<string, RulesTaste | null>;
  opinions: Opinion[];
}

interface RulesTaste {
  vector: Float32Array;
  liked: Float32Array[];
}

/**
 * The hand-tuned rules (services/recommend/core.ts) reduced to one score per place: the city's liked places (net votes over
 * everyone) make a taste, minus half the disliked ones; relevance is half the cosine to that taste, half the cosine to the
 * nearest liked place, plus the small rank prior. With nothing liked in the city, the catalogue's ranking.
 */
function rulesTaste(opinions: Opinion[], places: Map<string, ReplayPlace>, city: string): RulesTaste | null {
  const net = new Map<string, number>();
  for (const o of opinions) {
    const p = places.get(o.placeId);
    if (p?.city === city && p.vector) net.set(o.placeId, (net.get(o.placeId) ?? 0) + o.value * o.weight);
  }
  const liked = [...net].filter(([, n]) => n > 0);
  if (!liked.length) return null;
  const dims = places.get(liked[0]![0])!.vector!.length;
  const up = new Float32Array(dims);
  const down = new Float32Array(dims);
  let upTotal = 0;
  let downTotal = 0;
  for (const [id, n] of net) {
    const v = places.get(id)!.vector!;
    const target = n > 0 ? up : down;
    for (let i = 0; i < dims; i++) target[i] = target[i]! + Math.abs(n) * v[i]!;
    if (n > 0) upTotal += n;
    else downTotal -= n;
  }
  const taste = new Float32Array(dims);
  for (let i = 0; i < dims; i++) taste[i] = up[i]! / upTotal - (downTotal ? (0.5 * down[i]!) / downTotal : 0);
  return { vector: unit(taste), liked: liked.map(([id]) => places.get(id)!.vector!) };
}

export function methods(places: Map<string, ReplayPlace>): { name: string; score: Scorer; probability: boolean }[] {
  return [
    { name: "learned model", probability: true, score: (c, u, p) => predict(c.model, features(c.index, u, p)) },
    { name: "starting weights, no learning", probability: true, score: (c, u, p) => predict({ weights: priorWeights() }, features(c.index, u, p)) },
    {
      name: "rules (shipped before)",
      probability: false,
      score: (c, _u, p) => {
        const place = places.get(p)!;
        if (!c.rules.has(place.city)) c.rules.set(place.city, rulesTaste(c.opinions, places, place.city));
        const taste = c.rules.get(place.city);
        if (!taste || !place.vector) return rankScore(place.rank) - 1; // below every place that has a taste score
        let anchor = -1;
        for (const v of taste.liked) anchor = Math.max(anchor, dot(place.vector, v));
        return 0.5 * dot(place.vector, taste.vector) + 0.5 * anchor + 0.05 * prior(place.rank);
      },
    },
    { name: "catalogue rank", probability: false, score: (_c, _u, p) => rankScore(places.get(p)!.rank) },
  ];
}

/** Area under the ROC curve: the chance a random yes is scored above a random no (ties count half). */
export function auc(scores: readonly number[], labels: readonly number[]): number | null {
  const pairs = scores.map((s, i) => ({ s, y: labels[i]! })).sort((a, b) => a.s - b.s);
  const pos = labels.filter((y) => y === 1).length;
  const neg = labels.length - pos;
  if (!pos || !neg) return null;
  let rankSum = 0;
  for (let i = 0; i < pairs.length; ) {
    let j = i;
    while (j < pairs.length && pairs[j]!.s === pairs[i]!.s) j++;
    const avgRank = (i + 1 + j) / 2;
    for (let k = i; k < j; k++) if (pairs[k]!.y === 1) rankSum += avgRank;
    i = j;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

export interface ReplayRow {
  method: string;
  predicted: number;
  auc: number | null;
  /** Mean log loss of the probability (models only). */
  logLoss: number | null;
  /** Simulation only: the mean true chance of a yes over each member's top k unswiped cards. */
  topKTrueYes: number | null;
}

export interface ReplayReport {
  opinions: number;
  members: number;
  places: number;
  positives: number;
  checkpoints: number;
  rows: ReplayRow[];
  /** The model fitted on everything, to show what it learned. */
  finalWeights: Record<Feature, number>;
  finalFitted: boolean;
}

const round = (x: number | null, d = 3) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

export function replay(opinions: readonly Opinion[], placeList: readonly ReplayPlace[], partial: Partial<ReplayOptions> = {}): ReplayReport {
  const options = { ...DEFAULT_REPLAY, ...partial };
  const places = new Map(placeList.map((p) => [p.id, p]));
  const sorted = opinions.filter((o) => places.has(o.placeId)).sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "") || a.userId.localeCompare(b.userId) || a.placeId.localeCompare(b.placeId));
  const all = methods(places);
  const scores = new Map(all.map((m) => [m.name, [] as number[]]));
  const topK = new Map(all.map((m) => [m.name, [] as number[]]));
  const labels: number[] = [];
  let checkpoints = 0;
  const memberIds = [...new Set(sorted.map((o) => o.userId))].sort();

  for (let start = Math.min(options.warmup, sorted.length); start < sorted.length; start += options.block) {
    const before = sorted.slice(0, start);
    const index = buildIndex(before, places, { tuning: options.tuning, usePlans: false });
    const ctx: Checkpoint = { index, model: trainModel(index, options.tuning), rules: new Map(), opinions: before };
    checkpoints++;
    for (const o of sorted.slice(start, start + options.block)) {
      labels.push(o.value > 0 ? 1 : 0);
      for (const m of all) scores.get(m.name)!.push(m.score(ctx, o.userId, o.placeId));
    }
    // Deck quality against the hidden truth, on every other checkpoint to keep it quick.
    if (options.truth && checkpoints % 2 === 1) {
      for (const userId of memberIds) {
        const done = new Set(before.filter((o) => o.userId === userId).map((o) => o.placeId));
        const open = placeList.filter((p) => !done.has(p.id));
        if (open.length < options.k) continue;
        for (const m of all) {
          const ranked = open.map((p) => ({ id: p.id, s: m.score(ctx, userId, p.id) })).sort((a, b) => b.s - a.s || a.id.localeCompare(b.id));
          const top = ranked.slice(0, options.k);
          topK.get(m.name)!.push(top.reduce((s, t) => s + options.truth!(userId, t.id), 0) / top.length);
        }
      }
    }
  }

  const finalIndex = buildIndex(sorted, places, { tuning: options.tuning, usePlans: false });
  const final = trainModel(finalIndex, options.tuning);
  return {
    opinions: sorted.length,
    members: memberIds.length,
    places: placeList.length,
    positives: sorted.filter((o) => o.value > 0).length,
    checkpoints,
    rows: all.map((m) => {
      const s = scores.get(m.name)!;
      const tk = topK.get(m.name)!;
      return {
        method: m.name,
        predicted: s.length,
        auc: round(auc(s, labels)),
        logLoss: m.probability && s.length
          ? round(s.reduce((sum, p, i) => sum - Math.log(Math.min(1 - 1e-9, Math.max(1e-9, labels[i] ? p : 1 - p))), 0) / s.length)
          : null,
        topKTrueYes: tk.length ? round(tk.reduce((a, b) => a + b, 0) / tk.length) : null,
      };
    }),
    finalWeights: namedWeights(final),
    finalFitted: final.fitted,
  };
}

// --- simulated groups ------------------------------------------------------------------------------

export interface SimulationOptions {
  members: number;
  /** Swipe sessions per member; each is `cardsPerSession` cards from one city, in the catalogue's order (the old deck). */
  sessions: number;
  cardsPerSession: number;
  /** How sharply taste decides (log-odds per unit of cosine above the member's average). */
  sharpness: number;
  /** How much a member's taste is the group's (the rest is their own). */
  groupShare: number;
  /** Log-odds per unit of the catalogue's rank score: positive likes the famous places, negative prefers lesser-known ones. */
  rankLean: number;
  seed: number;
}

export const DEFAULT_SIMULATION: SimulationOptions = { members: 5, sessions: 12, cardsPerSession: 10, sharpness: 10, groupShare: 0.6, rankLean: 0.4, seed: 20261130 };

/**
 * A group with a hidden taste: the group leans toward one or two categories, each member mixes that with a category of
 * their own. A member says yes with probability sigmoid(sharpness * (cos(taste, place) - their average) + rankLean * rank - 0.2).
 * Returns the opinions, timestamped in swipe order, and the truth for the deck-quality measure.
 */
export function simulateGroup(placeList: readonly ReplayPlace[], partial: Partial<SimulationOptions> = {}) {
  const options = { ...DEFAULT_SIMULATION, ...partial };
  const random = mulberry32(options.seed);
  const withVector = placeList.filter((p) => p.vector);
  const dims = withVector[0]!.vector!.length;
  const byCategory = new Map<string, Float32Array[]>();
  for (const p of withVector) byCategory.set(p.category ?? "other", [...(byCategory.get(p.category ?? "other") ?? []), p.vector!]);
  const centers = [...byCategory].filter(([, vs]) => vs.length >= 3).sort((a, b) => a[0].localeCompare(b[0])).map(([, vs]) => {
    const c = new Float32Array(dims);
    for (const v of vs) for (let i = 0; i < dims; i++) c[i] = c[i]! + v[i]!;
    return unit(c);
  });
  const pick = () => centers[Math.floor(random() * centers.length)]!;
  const mix = (parts: [Float32Array, number][]) => {
    const out = new Float32Array(dims);
    for (const [v, w] of parts) for (let i = 0; i < dims; i++) out[i] = out[i]! + w * v[i]!;
    return unit(out);
  };
  const group = mix([[pick(), 1], [pick(), 0.6]]);
  const members = Array.from({ length: options.members }, (_, i) => ({
    id: `sim-${i + 1}`,
    taste: mix([[group, options.groupShare], [mix([[pick(), 1], [withVector[Math.floor(random() * withVector.length)]!.vector!, 0.5]]), 1 - options.groupShare]]),
  }));
  const truthTable = new Map<string, number>();
  for (const m of members) {
    const sims = placeList.map((p) => (p.vector ? dot(m.taste, p.vector) : 0));
    const mean = sims.reduce((a, b) => a + b, 0) / Math.max(1, sims.length);
    placeList.forEach((p, i) => {
      const z = options.sharpness * (sims[i]! - mean) + options.rankLean * rankScore(p.rank) - 0.2;
      truthTable.set(`${m.id}|${p.id}`, 1 / (1 + Math.exp(-z)));
    });
  }
  const truth = (userId: string, placeId: string) => truthTable.get(`${userId}|${placeId}`) ?? 0;

  const cities = [...new Set(placeList.map((p) => p.city))].sort();
  const opinions: Opinion[] = [];
  const seen = new Map(members.map((m) => [m.id, new Set<string>()]));
  let clock = Date.UTC(2026, 9, 1);
  for (let s = 0; s < options.sessions; s++) {
    for (const m of [...members].sort(() => random() - 0.5)) {
      const city = cities[Math.floor(random() * cities.length)]!;
      const deck = placeList
        .filter((p) => p.city === city && !seen.get(m.id)!.has(p.id))
        .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.id.localeCompare(b.id))
        .slice(0, options.cardsPerSession);
      for (const p of deck) {
        seen.get(m.id)!.add(p.id);
        clock += 60_000;
        const t = truth(m.id, p.id);
        const yes = random() < t;
        opinions.push({ userId: m.id, placeId: p.id, value: yes ? 1 : -1, weight: yes && t > 0.85 && random() < 0.3 ? 2 : 1, at: new Date(clock).toISOString() });
      }
    }
  }
  return { opinions, truth };
}

/** A synthetic catalogue for tests: `categories` clusters in `dims` dimensions, ranked within each city. */
export function syntheticPlaces(options: { cities: number; perCity: number; categories: number; dims: number; spread: number; seed: number }): ReplayPlace[] {
  const random = mulberry32(options.seed);
  const gauss = () => Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());
  const centers = Array.from({ length: options.categories }, () => unit(Float32Array.from({ length: options.dims }, gauss)));
  const out: ReplayPlace[] = [];
  for (let c = 0; c < options.cities; c++) {
    for (let i = 0; i < options.perCity; i++) {
      const k = Math.floor(random() * options.categories);
      const v = Float32Array.from(centers[k]!, (x) => x + options.spread * gauss() / Math.sqrt(options.dims));
      out.push({
        id: `c${c}-p${i}`,
        city: `C${c}`,
        category: `cat${k}`,
        tags: [`tag${k % 3}`],
        rank: i + 1,
        catalogue: true,
        planned: false,
        vector: unit(v),
      });
    }
  }
  return out;
}

export function renderReplay(report: ReplayReport, title: string): string {
  const f = (x: number | null) => (x == null ? "n/a" : x.toFixed(3));
  return [
    title,
    "",
    `${report.opinions} opinions (${report.positives} yes) from ${report.members} members on ${report.places} places; ${report.rows[0]?.predicted ?? 0} predicted after a warm-up, the model refitted at ${report.checkpoints} checkpoints.`,
    "",
    "| method | AUC on the next opinions | log loss | true yes-rate of the top 10 unswiped |",
    "|---|---|---|---|",
    ...report.rows.map((r) => `| ${r.method} | ${f(r.auc)} | ${f(r.logLoss)} | ${f(r.topKTrueYes)} |`),
    "",
    `Weights fitted on everything (${report.finalFitted ? "fitted" : "too little data: the starting weights"}): ${Object.entries(report.finalWeights).map(([k, v]) => `${k} ${v}`).join(", ")}`,
    "",
  ].join("\n");
}
