import type { FastifyBaseLogger } from "fastify";
import type { Repositories } from "../../repositories";
import type { SwipeMark, TripSignal } from "../../repositories/recommend";
import type { Search } from "../search/service";
import type { PhotoVectors } from "./photos";
import { MODEL_TUNING, buildIndex, namedWeights, trainModel, type Model, type ModelTuning, type Opinion, type PlaceInfo, type TasteIndex } from "./model";

/**
 * The learned model for one trip: its votes, must dos and plans read from the graph, the place vectors from the search
 * service's in-memory matrix, the fit cached until an opinion changes. Used by the swipe deck and "Suggested for this stop".
 */

export type Ranker = "model" | "rules";
export type RankerMode = Ranker | "ab";

/** Which ranker a member gets: the configured one, or for "ab" a stable half of the members each (a hash of the id). */
export function rankerFor(userId: string, mode: RankerMode): Ranker {
  if (mode !== "ab") return mode;
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 2 === 0 ? "model" : "rules";
}

/** Votes become opinions; a must do makes the member's yes count `mustWeight`. */
export function opinionsFrom(signals: readonly TripSignal[], swipes: readonly SwipeMark[], tuning: Pick<ModelTuning, "mustWeight"> = MODEL_TUNING): Opinion[] {
  const musts = new Set(swipes.filter((s) => s.dir === "must").map((s) => `${s.userId}|${s.activityId}`));
  const out: Opinion[] = [];
  for (const s of signals) {
    for (const v of s.votes) {
      if (v.value === 0) continue;
      const value = v.value > 0 ? 1 : -1;
      const must = value > 0 && musts.has(`${v.userId}|${s.id}`);
      out.push({ userId: v.userId, placeId: s.id, value, weight: must ? tuning.mustWeight : 1, at: v.at });
    }
  }
  return out;
}

/** What the model knows about each place. `extra` adds places nobody has an opinion on yet (the candidates). */
export function placesFrom(
  signals: readonly TripSignal[],
  extra: readonly Pick<PlaceInfo, "id" | "category" | "tags" | "rank" | "catalogue">[],
  vectorOf: (id: string) => Float32Array | null,
  photoOf: (id: string) => Float32Array | null = () => null,
): Map<string, PlaceInfo> {
  const places = new Map<string, PlaceInfo>();
  for (const s of signals) {
    places.set(s.id, { id: s.id, category: s.category, tags: s.tags, rank: s.rank, catalogue: s.catalogue, planned: s.planCount > 0, vector: vectorOf(s.id), photo: photoOf(s.id) });
  }
  for (const e of extra) {
    if (places.has(e.id)) continue;
    places.set(e.id, { id: e.id, category: e.category, tags: e.tags, rank: e.rank, catalogue: e.catalogue, planned: false, vector: vectorOf(e.id), photo: photoOf(e.id) });
  }
  return places;
}

/** Changes whenever an opinion, a must do or a plan does, so the cached fit is never stale. */
function signatureOf(signals: readonly TripSignal[], swipes: readonly SwipeMark[], vectors: boolean, photos: string): string {
  let h = 0x811c9dc5;
  const mix = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  mix(vectors ? "v" : "-");
  mix(photos);
  for (const s of signals) {
    mix(`${s.id}:${s.planCount}`);
    for (const v of s.votes) mix(`${v.userId}${v.value}${v.at ?? ""}`);
  }
  for (const s of [...swipes].sort((a, b) => `${a.userId}${a.activityId}`.localeCompare(`${b.userId}${b.activityId}`))) mix(`${s.userId}${s.activityId}${s.dir}`);
  return `${signals.length}:${swipes.length}:${h}`;
}

export interface TripModel {
  model: Model;
  /** The index over the trip's opinions and the given candidates: what `features` reads. */
  index: TasteIndex;
  swipes: SwipeMark[];
  signals: TripSignal[];
  vectors: boolean;
  /** Photo vectors were loaded and used. */
  photos: boolean;
}

export interface LearnerDeps {
  repos: Pick<Repositories, "recommend">;
  search: Pick<Search, "vectorMatrix">;
  log: Pick<FastifyBaseLogger, "info">;
  /** Photo vectors of the swipe cards (PHOTO_VECTORS_LOCATION); without them the photo features are 0. */
  photos?: PhotoVectors;
  tuning?: ModelTuning;
  /** Trips whose fit is kept in memory. */
  cacheSize?: number;
}

export type Learner = ReturnType<typeof createLearner>;

export function createLearner(deps: LearnerDeps) {
  const tuning = deps.tuning ?? MODEL_TUNING;
  const cacheSize = deps.cacheSize ?? 50;
  const cache = new Map<string, { signature: string; model: Model }>();

  /** The trip's model, with an index that also covers `candidates` so they can be scored. */
  async function forTrip(tripId: string, candidates: readonly Pick<PlaceInfo, "id" | "category" | "tags" | "rank" | "catalogue">[] = []): Promise<TripModel> {
    const [signals, swipes, matrix, photoMatrix] = await Promise.all([
      deps.repos.recommend.tripSignals(tripId),
      deps.repos.recommend.tripSwipes(tripId),
      deps.search.vectorMatrix(),
      deps.photos ? deps.photos.get() : Promise.resolve(null),
    ]);
    const vectorOf = (id: string) => (matrix ? matrix.unitVector(id) : null);
    const photoOf = (id: string) => (photoMatrix ? photoMatrix.unitVector(id) : null);
    const opinions = opinionsFrom(signals, swipes, tuning);
    const signature = signatureOf(signals, swipes, matrix !== null, photoMatrix ? `${photoMatrix.manifest.created_at}:${photoMatrix.size}` : "-");
    let model = cache.get(tripId)?.signature === signature ? cache.get(tripId)!.model : null;
    if (!model) {
      const started = Date.now();
      model = trainModel(buildIndex(opinions, placesFrom(signals, [], vectorOf, photoOf), { tuning }), tuning);
      cache.delete(tripId);
      cache.set(tripId, { signature, model });
      while (cache.size > cacheSize) cache.delete(cache.keys().next().value!);
      deps.log.info(
        { tripId, examples: model.examples, positives: model.positives, members: model.members, fitted: model.fitted, ms: Date.now() - started, weights: model.fitted ? namedWeights(model) : undefined },
        "recommend model fitted",
      );
    }
    const index = buildIndex(opinions, placesFrom(signals, candidates, vectorOf, photoOf), { tuning });
    return { model, index, swipes, signals, vectors: matrix !== null, photos: photoMatrix !== null };
  }

  return { forTrip };
}
