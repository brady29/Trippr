import { createHmac } from "node:crypto";
import type { ShownOutcome, SwipeEvent, SwipeMark, TripSignal } from "../../repositories/recommend";
import { opinionsFrom, placesFrom } from "../recommend/learn";
import { FEATURES, MODEL_TUNING, buildIndex, features, predict, priorWeights, trainModel, type Opinion } from "../recommend/model";

/**
 * The BigQuery export (`pnpm recommend-export`): the trips' opinions with the learned model's features as they stood
 * BEFORE each opinion (a replay, refitted every `block` opinions), the in-app model's score at that moment, the swipes
 * with their deck positions and rankers, and the suggestion outcomes. BQML models are trained on the first table and
 * compared with the in-app model on the same later rows (apps/api/bigquery/*.sql).
 *
 * Privacy: trip and member ids are replaced by an HMAC with a secret salt (EXPORT_SALT), so the warehouse can group rows by
 * member without holding who they are; no names, comments or titles are exported, only place ids, cities and categories.
 */

export const featureColumn = (f: string) => `f_${f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`;

export function pseudonym(salt: string, kind: string, id: string): string {
  return createHmac("sha256", salt).update(`${kind}:${id}`).digest("hex").slice(0, 16);
}

export interface OpinionRow {
  trip: string;
  member: string;
  place_id: string;
  city: string | null;
  category: string | null;
  catalogue: boolean;
  at: string;
  label: number;
  weight: number;
  must: boolean;
  /** The in-app model's chance of a yes, fitted on the opinions before this one. */
  model_p: number;
  /** The starting weights' chance (no learning). */
  prior_p: number;
  model_fitted: boolean;
  [feature: `f_${string}`]: number;
}

export function opinionRows(input: {
  trips: { tripId: string; signals: TripSignal[]; swipes: SwipeMark[] }[];
  vectorOf: (id: string) => Float32Array | null;
  photoOf?: (id: string) => Float32Array | null;
  salt: string;
  block?: number;
}): OpinionRow[] {
  const block = input.block ?? 25;
  const out: OpinionRow[] = [];
  const prior = { weights: priorWeights() };
  for (const trip of input.trips) {
    const places = placesFrom(trip.signals, [], input.vectorOf, input.photoOf);
    const info = new Map(trip.signals.map((s) => [s.id, s]));
    const musts = new Set(trip.swipes.filter((s) => s.dir === "must").map((s) => `${s.userId}|${s.activityId}`));
    const all = opinionsFrom(trip.signals, trip.swipes)
      .filter((o) => o.at)
      .sort((a, b) => a.at!.localeCompare(b.at!) || a.userId.localeCompare(b.userId) || a.placeId.localeCompare(b.placeId));
    for (let start = 0; start < all.length; start += block) {
      const before: Opinion[] = all.slice(0, start);
      const index = buildIndex(before, places, { usePlans: false });
      const model = trainModel(index, MODEL_TUNING);
      for (const o of all.slice(start, start + block)) {
        const x = features(index, o.userId, o.placeId);
        const s = info.get(o.placeId);
        const row = {
          trip: pseudonym(input.salt, "trip", trip.tripId),
          member: pseudonym(input.salt, "member", o.userId),
          place_id: o.placeId,
          city: s?.cityCode ?? null,
          category: s?.category ?? null,
          catalogue: s?.catalogue ?? false,
          at: o.at!,
          label: o.value > 0 ? 1 : 0,
          weight: o.weight,
          must: musts.has(`${o.userId}|${o.placeId}`),
          model_p: round(predict(model, x)),
          prior_p: round(predict(prior, x)),
          model_fitted: model.fitted,
        } as OpinionRow;
        FEATURES.forEach((f, j) => {
          row[featureColumn(f) as `f_${string}`] = round(x[j]!);
        });
        out.push(row);
      }
    }
  }
  return out;
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;

export function swipeRows(events: readonly SwipeEvent[], salt: string) {
  return events.map((e) => ({
    trip: pseudonym(salt, "trip", e.tripId),
    member: pseudonym(salt, "member", e.userId),
    place_id: e.activityId,
    dir: e.dir,
    yes: e.dir === "yes" || e.dir === "must",
    at: e.at,
    position: e.position,
    source: e.source,
    ranker: e.ranker,
    score: e.score,
  }));
}

export function shownRows(outcomes: readonly ShownOutcome[]) {
  return outcomes.map((o) => ({
    because: o.because,
    basis: o.basis,
    ranker: o.ranker,
    position: o.position,
    shown_at: o.shownAt,
    vote: o.vote,
    voted_at: o.votedAt,
    planned: o.planned,
    taken: (o.vote ?? 0) > 0 && o.votedAt != null && o.votedAt >= o.shownAt ? true : o.planned,
  }));
}

type Field = { name: string; type: "STRING" | "INT64" | "FLOAT64" | "BOOL" | "TIMESTAMP"; mode: "NULLABLE" | "REQUIRED" };
const f = (name: string, type: Field["type"], mode: Field["mode"] = "NULLABLE"): Field => ({ name, type, mode });

/** The BigQuery schemas for `bq load` (explicit, so a type never depends on the first rows). */
export const SCHEMAS: Record<"opinions" | "swipes" | "shown", Field[]> = {
  opinions: [
    f("trip", "STRING", "REQUIRED"),
    f("member", "STRING", "REQUIRED"),
    f("place_id", "STRING", "REQUIRED"),
    f("city", "STRING"),
    f("category", "STRING"),
    f("catalogue", "BOOL"),
    f("at", "TIMESTAMP", "REQUIRED"),
    f("label", "INT64", "REQUIRED"),
    f("weight", "FLOAT64"),
    f("must", "BOOL"),
    f("model_p", "FLOAT64"),
    f("prior_p", "FLOAT64"),
    f("model_fitted", "BOOL"),
    ...FEATURES.map((name) => f(featureColumn(name), "FLOAT64")),
  ],
  swipes: [
    f("trip", "STRING", "REQUIRED"),
    f("member", "STRING", "REQUIRED"),
    f("place_id", "STRING", "REQUIRED"),
    f("dir", "STRING", "REQUIRED"),
    f("yes", "BOOL"),
    f("at", "TIMESTAMP", "REQUIRED"),
    f("position", "INT64"),
    f("source", "STRING"),
    f("ranker", "STRING"),
    f("score", "FLOAT64"),
  ],
  shown: [
    f("because", "STRING"),
    f("basis", "STRING"),
    f("ranker", "STRING"),
    f("position", "INT64"),
    f("shown_at", "TIMESTAMP"),
    f("vote", "INT64"),
    f("voted_at", "TIMESTAMP"),
    f("planned", "BOOL"),
    f("taken", "BOOL"),
  ],
};

export const ndjson = (rows: readonly object[]) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
