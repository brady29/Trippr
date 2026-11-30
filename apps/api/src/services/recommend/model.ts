import { dot, unit } from "./core";

/**
 * A learned preference model: "will this member say yes to this place?", fitted on the trip's own swipes and votes.
 *
 * It is a logistic regression over a dozen features that are each relative to the member being scored: how close the place
 * is in meaning to what THEY liked and turned down (in any city of the trip), to what the rest of the group liked, how the
 * others voted on this very place, how the member and the group feel about its category and tags, and the catalogue's own
 * ranking. One set of weights serves every member; the features make it personal.
 *
 * Why this and not something bigger: a trip has a handful of members and a few hundred to a few thousand opinions. That is
 * enough to fit a dozen weights, not a matrix factorisation or a neural network. The fit is pulled toward PRIOR (an L2
 * penalty on the distance from it), and PRIOR ranks roughly as the hand-tuned rules did, so a trip with few votes behaves
 * like before and the weights move as opinions arrive. Nothing here reads a database or calls a model: it is plain arithmetic
 * over vectors already in memory, a few milliseconds per trip.
 */

export const FEATURES = [
  "bias",
  /** Cosine to the nearest place this member liked (any city), 0 without one. */
  "meLikedMax",
  /** Cosine to the weighted average of what this member liked. */
  "meLikedMean",
  /** Cosine to the nearest place this member turned down. */
  "meDislikedMax",
  /** Cosine to the average of what the rest of the group liked or planned. */
  "groupLiked",
  /** The others' net votes on this place, per other member (-1..1). */
  "othersVote",
  /** This member's smoothed lean on the place's category (-1..1). */
  "meCategory",
  /** The rest of the group's lean on the category. */
  "groupCategory",
  /** This member's average lean on the place's tags. */
  "meTag",
  /** The catalogue's ranking in the city, 1 for the best place (0 for the group's own ideas). */
  "rank",
  /** One of the group's own ideas rather than a catalogue place. */
  "ownIdea",
  /** Planned in some route of the trip. */
  "planned",
  /** The place has no vector, so the similarity features are 0. */
  "noVector",
  /** Cosine of the card's photos to the average photo of what this member liked (photo vectors, when loaded). */
  "mePhotoLiked",
  /** Cosine of the card's photos to the average photo of what this member turned down. */
  "mePhotoDisliked",
  /** Cosine of the card's photos to the average photo of what the rest of the group liked. */
  "groupPhoto",
  /** The card has no photo vector, so the photo features are 0. */
  "noPhoto",
] as const;
export type Feature = (typeof FEATURES)[number];
export const DIMS = FEATURES.length;

/**
 * The weights before any data, in log-odds per unit of the feature. A choice, not a fit: similarity to what the member and the
 * group liked pulls up, similarity to what the member turned down pulls down, the others' votes and the catalogue's ranking
 * nudge. With no opinions at all every similarity is 0 and this ranks by the catalogue, like the rules' cold start.
 */
export const PRIOR: Record<Feature, number> = {
  bias: 0,
  meLikedMax: 2,
  meLikedMean: 2,
  meDislikedMax: -2,
  groupLiked: 1.5,
  othersVote: 1.5,
  meCategory: 1,
  groupCategory: 0.5,
  meTag: 0.5,
  rank: 0.5,
  ownIdea: 0.3,
  planned: 0.5,
  noVector: 0,
  mePhotoLiked: 1,
  mePhotoDisliked: -1,
  groupPhoto: 0.5,
  noPhoto: 0,
};

export const MODEL_TUNING = {
  /** Strength of the pull toward PRIOR. Chosen with the replay evaluation (docs/data-platform.md, "Learned ranking"). */
  lambda: 4,
  /** The bias is barely held: the share of yes votes is the data's to say. */
  biasLambda: 0.1,
  /** A "must do" counts as this many yes votes in the fit and in the member's taste. */
  mustWeight: 2,
  /** Below this many opinions of each kind (yes and no) the prior is used as it is. */
  minPerClass: 3,
  /** A member's nearest-liked search looks at this many of their most recent opinions of each kind at most. */
  maxAnchors: 300,
  /** The fit uses this many of the most recent opinions at most. */
  maxExamples: 4000,
} as const;
export type ModelTuning = { -readonly [K in keyof typeof MODEL_TUNING]: number };

// --- inputs ----------------------------------------------------------------------------------------

/** What the model knows about a place. */
export interface PlaceInfo {
  id: string;
  category: string | null;
  tags: string[];
  rank: number | null;
  catalogue: boolean;
  planned: boolean;
  /** Unit vector, or null. */
  vector: Float32Array | null;
  /** Unit photo vector (the card's photos), or null; absent when no photo vectors are loaded. */
  photo?: Float32Array | null;
}

/** One member's yes or no on one place. A "must do" is a yes with more weight. */
export interface Opinion {
  userId: string;
  placeId: string;
  value: 1 | -1;
  /** 1 for a vote, `mustWeight` for a must do. */
  weight: number;
  /** ISO time, when known (orders the replay and picks the most recent opinions). */
  at: string | null;
}

// --- the index: everything the features need, built once per trip ----------------------------------

interface Lean {
  up: number;
  down: number;
}

interface MemberTaste {
  liked: { id: string; vector: Float32Array; weight: number }[];
  disliked: { id: string; vector: Float32Array; weight: number }[];
  /** Weighted sum of liked vectors. */
  likedSum: Float32Array | null;
  /** Weighted sums of the photo vectors of what they liked and turned down. */
  photoLiked: Float32Array | null;
  photoDisliked: Float32Array | null;
  category: Map<string, Lean>;
  tag: Map<string, Lean>;
  /** placeId -> this member's opinion. */
  on: Map<string, Opinion>;
}

export interface TasteIndex {
  places: Map<string, PlaceInfo>;
  members: Map<string, MemberTaste>;
  /** Everyone's liked vectors, weighted, plus the planned places: the group's taste. */
  groupSum: Float32Array | null;
  /** Everyone's liked photo vectors, weighted. */
  groupPhotoSum: Float32Array | null;
  /** Category and tag leans over every member. */
  category: Map<string, Lean>;
  /** placeId -> every opinion on it. */
  opinionsOn: Map<string, Opinion[]>;
  /** Plans enter the group's taste with this weight. */
  planWeight: number;
  dims: number;
}

const add = (sum: Float32Array, v: Float32Array, w: number) => {
  for (let i = 0; i < sum.length; i++) sum[i] = sum[i]! + w * v[i]!;
};

const bump = (map: Map<string, Lean>, key: string, value: 1 | -1, w: number) => {
  const lean = map.get(key) ?? { up: 0, down: 0 };
  if (value > 0) lean.up += w;
  else lean.down += w;
  map.set(key, lean);
};

const byRecent = (a: Opinion, b: Opinion) => (b.at ?? "").localeCompare(a.at ?? "") || a.placeId.localeCompare(b.placeId);

/**
 * The trip's opinions, organised so a feature is a few lookups and dot products. `usePlans` false leaves plans out of the
 * group's taste and the "planned" feature (the replay does, because plans carry no time and would leak the future).
 */
export function buildIndex(
  opinions: readonly Opinion[],
  places: Map<string, PlaceInfo>,
  options: { tuning?: ModelTuning; planWeight?: number; usePlans?: boolean } = {},
): TasteIndex {
  const tuning = options.tuning ?? MODEL_TUNING;
  const planWeight = options.planWeight ?? 1.5;
  let dims = 0;
  let photoDims = 0;
  for (const p of places.values()) {
    if (!dims && p.vector) dims = p.vector.length;
    if (!photoDims && p.photo) photoDims = p.photo.length;
    if (dims && photoDims) break;
  }
  const members = new Map<string, MemberTaste>();
  const opinionsOn = new Map<string, Opinion[]>();
  const category = new Map<string, Lean>();
  const groupSum = dims ? new Float32Array(dims) : null;
  const groupPhotoSum = photoDims ? new Float32Array(photoDims) : null;

  for (const o of [...opinions].sort(byRecent)) {
    const place = places.get(o.placeId);
    if (!place) continue;
    let m = members.get(o.userId);
    if (!m) {
      m = {
        liked: [],
        disliked: [],
        likedSum: dims ? new Float32Array(dims) : null,
        photoLiked: photoDims ? new Float32Array(photoDims) : null,
        photoDisliked: photoDims ? new Float32Array(photoDims) : null,
        category: new Map(),
        tag: new Map(),
        on: new Map(),
      };
      members.set(o.userId, m);
    }
    if (m.on.has(o.placeId)) continue; // one opinion per member and place: the most recent
    m.on.set(o.placeId, o);
    opinionsOn.set(o.placeId, [...(opinionsOn.get(o.placeId) ?? []), o]);
    if (place.category) {
      bump(m.category, place.category, o.value, o.weight);
      bump(category, place.category, o.value, o.weight);
    }
    for (const t of place.tags) bump(m.tag, t, o.value, o.weight);
    if (place.vector) {
      const list = o.value > 0 ? m.liked : m.disliked;
      if (list.length < tuning.maxAnchors) list.push({ id: o.placeId, vector: place.vector, weight: o.weight });
      if (o.value > 0) {
        add(m.likedSum!, place.vector, o.weight);
        add(groupSum!, place.vector, o.weight);
      }
    }
    if (place.photo && photoDims) {
      add(o.value > 0 ? m.photoLiked! : m.photoDisliked!, place.photo, o.weight);
      if (o.value > 0) add(groupPhotoSum!, place.photo, o.weight);
    }
  }
  const usePlans = options.usePlans ?? true;
  if (groupSum && usePlans) for (const p of places.values()) if (p.planned && p.vector) add(groupSum, p.vector, planWeight);
  const index: TasteIndex = { places, members, groupSum, groupPhotoSum, category, opinionsOn, planWeight, dims };
  if (!usePlans) {
    const unplanned = new Map<string, PlaceInfo>();
    for (const [id, p] of places) unplanned.set(id, p.planned ? { ...p, planned: false } : p);
    index.places = unplanned;
  }
  return index;
}

// --- features --------------------------------------------------------------------------------------

const smoothed = (l: Lean | undefined, minus?: { value: 1 | -1; weight: number }) => {
  let up = l?.up ?? 0;
  let down = l?.down ?? 0;
  if (minus) {
    if (minus.value > 0) up -= minus.weight;
    else down -= minus.weight;
  }
  return (up - down) / (up + down + 2);
};

/** Cosine between a unit vector and an unnormalised sum, or 0 when the sum is (nearly) zero. */
function cosToSum(v: Float32Array, sum: Float32Array | null, minus: { vector: Float32Array; weight: number }[]): number {
  if (!sum) return 0;
  let any = false;
  const s = Float32Array.from(sum);
  for (const m of minus) if (m.weight) add(s, m.vector, -m.weight);
  for (let i = 0; i < s.length; i++) if (Math.abs(s[i]!) > 1e-6) {
    any = true;
    break;
  }
  return any ? dot(v, unit(s)) : 0;
}

function nearest(v: Float32Array, list: { id: string; vector: Float32Array }[], skip: string): number {
  let best = 0;
  let found = false;
  for (const q of list) {
    if (q.id === skip) continue;
    const sim = dot(v, q.vector);
    if (!found || sim > best) {
      best = sim;
      found = true;
    }
  }
  return found ? best : 0;
}

/** 1 for the best-ranked place, 0.5 at rank 11, 0.25 at rank 31: the rules' cold-start curve. */
export const rankScore = (rank: number | null) => (rank == null || rank < 1 ? 0 : 1 / (1 + (rank - 1) / 10));

/**
 * The features of `placeId` for `userId`. Whatever the index holds about this member's (or anyone's) opinion on this very
 * place is left out of the member's taste, the group's taste and the leans, so a training row never sees its own label;
 * the others' votes on it stay in (`othersVote`), since they are known when a card is shown.
 */
export function features(index: TasteIndex, userId: string, placeId: string): Float64Array {
  const x = new Float64Array(DIMS);
  const place = index.places.get(placeId);
  x[0] = 1;
  if (!place) return x;
  const me = index.members.get(userId);
  const mine = me?.on.get(placeId);
  const onIt = index.opinionsOn.get(placeId) ?? [];
  const v = place.vector;

  if (v && me) {
    x[1] = nearest(v, me.liked, placeId);
    x[2] = cosToSum(v, me.likedSum, mine && mine.value > 0 ? [{ vector: v, weight: mine.weight }] : []);
    x[3] = nearest(v, me.disliked, placeId);
  }
  if (v && index.groupSum) {
    // The group without this member, and without anything on this place (its likes and its plan).
    const minus: { vector: Float32Array; weight: number }[] = [];
    let othersLikes = 0;
    if (me?.likedSum) minus.push({ vector: me.likedSum, weight: 1 });
    for (const o of onIt) if (o.userId !== userId && o.value > 0) othersLikes += o.weight;
    if (othersLikes) minus.push({ vector: v, weight: othersLikes });
    if (place.planned) minus.push({ vector: v, weight: index.planWeight });
    // me.likedSum already includes my like of this place (if any), so it is not subtracted twice.
    x[4] = cosToSum(v, index.groupSum, minus);
  }

  const others = [...index.members.keys()].filter((id) => id !== userId).length;
  let net = 0;
  for (const o of onIt) if (o.userId !== userId) net += o.value;
  x[5] = others ? net / others : 0;

  if (place.category) {
    x[6] = smoothed(me?.category.get(place.category), mine);
    // The group's lean without this member's opinions in the category, and without anyone's opinion on this place.
    const all = index.category.get(place.category);
    const mineIn = me?.category.get(place.category);
    const rest: Lean = { up: (all?.up ?? 0) - (mineIn?.up ?? 0), down: (all?.down ?? 0) - (mineIn?.down ?? 0) };
    for (const o of onIt) if (o.userId !== userId) {
      if (o.value > 0) rest.up -= o.weight;
      else rest.down -= o.weight;
    }
    x[7] = smoothed(rest);
  }
  if (place.tags.length && me) {
    let sum = 0;
    for (const t of place.tags) sum += smoothed(me.tag.get(t), mine);
    x[8] = sum / place.tags.length;
  }
  x[9] = place.catalogue ? rankScore(place.rank) : 0;
  x[10] = place.catalogue ? 0 : 1;
  x[11] = place.planned ? 1 : 0;
  x[12] = v ? 0 : 1;

  const photo = place.photo ?? null;
  if (photo) {
    if (me) {
      x[13] = cosToSum(photo, me.photoLiked, mine && mine.value > 0 ? [{ vector: photo, weight: mine.weight }] : []);
      x[14] = cosToSum(photo, me.photoDisliked, mine && mine.value < 0 ? [{ vector: photo, weight: mine.weight }] : []);
    }
    if (index.groupPhotoSum) {
      const minus: { vector: Float32Array; weight: number }[] = [];
      if (me?.photoLiked) minus.push({ vector: me.photoLiked, weight: 1 });
      let othersLikes = 0;
      for (const o of onIt) if (o.userId !== userId && o.value > 0) othersLikes += o.weight;
      if (othersLikes) minus.push({ vector: photo, weight: othersLikes });
      x[15] = cosToSum(photo, index.groupPhotoSum, minus);
    }
  }
  x[16] = photo ? 0 : 1;
  return x;
}

// --- fitting ---------------------------------------------------------------------------------------

export interface Model {
  weights: Float64Array;
  /** False when there was too little data and the prior is used as it is. */
  fitted: boolean;
  examples: number;
  positives: number;
  members: number;
}

export const priorWeights = () => Float64Array.from(FEATURES.map((f) => PRIOR[f]));

const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

/** Solves A x = b for a symmetric positive-definite A (Cholesky). A is n x n, row-major. */
export function solveSpd(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j]!;
      for (let k = 0; k < j; k++) s -= L[i * n + k]! * L[j * n + k]!;
      if (i === j) L[i * n + i] = Math.sqrt(Math.max(s, 1e-12));
      else L[i * n + j] = s / L[j * n + j]!;
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    for (let k = 0; k < i; k++) s -= L[i * n + k]! * y[k]!;
    y[i] = s / L[i * n + i]!;
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let k = i + 1; k < n; k++) s -= L[k * n + i]! * x[k]!;
    x[i] = s / L[i * n + i]!;
  }
  return x;
}

/**
 * Weighted logistic regression with an L2 pull toward `prior`, by Newton's method with a backtracking line search: minimise
 * sum c_i [log(1 + e^z_i) - y_i z_i] + (1/2) sum_j lambda_j (w_j - prior_j)^2, the bias held by `biasLambda` instead of
 * `lambda`. The objective is strictly convex, so there is one answer; the line search makes every step lower the objective,
 * so a far-off start or nearly separable data cannot make it diverge. A feature that is the same on every row (all zeros,
 * or a constant like `noPhoto` when no photo vectors are loaded) carries no information apart from the bias and is held at
 * its prior.
 */
export function fitLogistic(
  rows: readonly Float64Array[],
  labels: readonly number[],
  weights: readonly number[],
  prior: Float64Array,
  tuning: Pick<ModelTuning, "lambda" | "biasLambda"> = MODEL_TUNING,
): Float64Array {
  const n = prior.length;
  const w = Float64Array.from(prior);
  if (!rows.length) return w;
  const reg = (j: number) => (j === 0 ? tuning.biasLambda : tuning.lambda);
  // Columns that vary; the others stay at the prior.
  const free: number[] = [0];
  for (let j = 1; j < n; j++) {
    const first = rows[0]![j]!;
    if (rows.some((x) => x[j] !== first)) free.push(j);
  }
  const m = free.length;
  const softplus = (z: number) => (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z)));
  const zOf = (x: Float64Array, v: Float64Array) => {
    let z = 0;
    for (let j = 0; j < n; j++) z += v[j]! * x[j]!;
    return z;
  };
  const objective = (v: Float64Array) => {
    let f = 0;
    for (let r = 0; r < rows.length; r++) {
      const z = zOf(rows[r]!, v);
      f += weights[r]! * (softplus(z) - labels[r]! * z);
    }
    for (const j of free) f += 0.5 * reg(j) * (v[j]! - prior[j]!) ** 2;
    return f;
  };

  let current = objective(w);
  for (let iter = 0; iter < 100; iter++) {
    const g = new Float64Array(m);
    const H = new Float64Array(m * m);
    for (let r = 0; r < rows.length; r++) {
      const x = rows[r]!;
      const p = sigmoid(zOf(x, w));
      const c = weights[r]!;
      const err = c * (p - labels[r]!);
      const curv = c * p * (1 - p);
      for (let a = 0; a < m; a++) {
        const xa = x[free[a]!]!;
        if (xa === 0) continue;
        g[a] = g[a]! + err * xa;
        for (let b = 0; b <= a; b++) H[a * m + b] = H[a * m + b]! + curv * xa * x[free[b]!]!;
      }
    }
    for (let a = 0; a < m; a++) {
      const j = free[a]!;
      g[a] = g[a]! + reg(j) * (w[j]! - prior[j]!);
      H[a * m + a] = H[a * m + a]! + reg(j);
      for (let b = 0; b < a; b++) H[b * m + a] = H[a * m + b]!;
    }
    const step = solveSpd(H, g, m); // the Newton direction is -step
    let slope = 0;
    for (let a = 0; a < m; a++) slope -= g[a]! * step[a]!;
    if (-slope < 1e-10) break; // the decrease Newton promises is negligible: converged
    let t = 1;
    let next = w;
    let value = current;
    for (let k = 0; k < 40; k++) {
      next = Float64Array.from(w);
      for (let a = 0; a < m; a++) next[free[a]!] = w[free[a]!]! - t * step[a]!;
      value = objective(next);
      if (value <= current + 1e-4 * t * slope) break;
      t /= 2;
    }
    if (value > current) break; // no step lowers it any more
    let biggest = 0;
    for (let a = 0; a < m; a++) biggest = Math.max(biggest, Math.abs(next[free[a]!]! - w[free[a]!]!));
    w.set(next);
    current = value;
    if (biggest < 1e-8) break;
  }
  return w;
}

/** The training rows: one per member and place they said yes or no to, with features that leave that opinion out. */
export function trainingRows(index: TasteIndex, tuning: ModelTuning = MODEL_TUNING) {
  const all: Opinion[] = [];
  for (const m of index.members.values()) all.push(...m.on.values());
  const recent = all.sort(byRecent).slice(0, tuning.maxExamples);
  return {
    rows: recent.map((o) => features(index, o.userId, o.placeId)),
    labels: recent.map((o) => (o.value > 0 ? 1 : 0)),
    weights: recent.map((o) => o.weight),
  };
}

/** Fits the model on everything in the index; with too little data (or only yes, or only no) it is the prior. */
export function trainModel(index: TasteIndex, tuning: ModelTuning = MODEL_TUNING, prior: Float64Array = priorWeights()): Model {
  const { rows, labels, weights } = trainingRows(index, tuning);
  const positives = labels.filter((y) => y === 1).length;
  const negatives = labels.length - positives;
  const base = { examples: labels.length, positives, members: index.members.size };
  if (positives < tuning.minPerClass || negatives < tuning.minPerClass) return { weights: Float64Array.from(prior), fitted: false, ...base };
  return { weights: fitLogistic(rows, labels, weights, prior, tuning), fitted: true, ...base };
}

/** P(yes) for this member and place. */
export function predict(model: Pick<Model, "weights">, x: Float64Array): number {
  let z = 0;
  for (let j = 0; j < x.length; j++) z += model.weights[j]! * x[j]!;
  return sigmoid(z);
}

/** The weights by name, rounded, for logs, the eval report and the response summary. */
export function namedWeights(model: Pick<Model, "weights">): Record<Feature, number> {
  return Object.fromEntries(FEATURES.map((f, j) => [f, Math.round(model.weights[j]! * 1000) / 1000])) as Record<Feature, number>;
}
