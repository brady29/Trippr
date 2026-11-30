/**
 * The recommendations' data for BigQuery: every trip's opinions with the learned model's features as they stood before
 * each one (and the in-app model's score then), every swipe with its deck position and ranker, and every suggestion shown
 * with what became of it. Trip and member ids are pseudonymised with EXPORT_SALT. The recommend-gcp workflow loads the
 * files with `bq load` and runs apps/api/bigquery/*.sql (BQML models, the comparison, the views).
 *
 *   pnpm recommend-export --out ./recommend-export          # opinions.ndjson, swipes.ndjson, shown.ndjson, schema-*.json, manifest.json
 *
 * Options: --out LOCATION (a folder or gs://bucket/prefix; default ./recommend-export), --date YYYY-MM-DD (the run's folder),
 * --since YYYY-MM-DD (swipes and suggestions from then; default a year back), --trip ID, --block 25 (opinions per refit).
 * Env: the database (as the API), EXPORT_SALT (a long random secret; the same salt keeps pseudonyms stable between runs),
 * PHOTO_VECTORS_LOCATION (optional: the photo features).
 */
import { loadConfig } from "./config";
import { createGraphClient } from "./db";
import { createRepositories } from "./repositories";
import { ndjson, opinionRows, SCHEMAS, shownRows, swipeRows } from "./services/gcp/export";
import { openOutput } from "./services/gcp/output";
import { required } from "./services/gcp/vertex";
import { createPhotoVectors } from "./services/recommend/photos";
import { loadMatrix } from "./services/search/matrix";

const log = {
  info: (obj: unknown, msg?: string) => console.log(JSON.stringify({ level: 30, msg, ...(obj as object) })),
  warn: (obj: unknown, msg?: string) => console.warn(JSON.stringify({ level: 40, msg, ...(obj as object) })),
};
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const config = loadConfig();
const salt = required(process.env, "EXPORT_SALT", "a secret that turns trip and member ids into pseudonyms");
if (salt.length < 16) throw new Error("EXPORT_SALT should be at least 16 characters");
const out = option("--out") ?? "./recommend-export";
const date = option("--date") ?? new Date().toISOString().slice(0, 10);
const since = option("--since") ?? new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);

const db = await createGraphClient(config);
let exitCode = 0;
try {
  const repos = createRepositories(db);
  const state = await repos.search.indexState();
  const matrix = state && state.count > 0 ? await loadMatrix(repos.search, state.dims, state.count) : null;
  const photos = await createPhotoVectors({ location: config.PHOTO_VECTORS_LOCATION, log }).get();
  const tripIds = (await repos.recommend.photoTargets(option("--trip") ?? null)).map((t) => t.tripId);
  const trips = [];
  for (const tripId of tripIds) {
    const [signals, swipes] = await Promise.all([repos.recommend.tripSignals(tripId), repos.recommend.tripSwipes(tripId)]);
    trips.push({ tripId, signals, swipes });
  }
  const opinions = opinionRows({
    trips,
    vectorOf: (id) => matrix?.unitVector(id) ?? null,
    photoOf: (id) => photos?.unitVector(id) ?? null,
    salt,
    block: Number(option("--block") ?? 25),
  });
  const swipes = swipeRows(await repos.recommend.swipeEvents(since), salt);
  const shown = shownRows(await repos.recommend.onlineOutcomes(since));

  const store = await openOutput(out);
  await store.write(date, "opinions.ndjson", ndjson(opinions));
  await store.write(date, "swipes.ndjson", ndjson(swipes));
  await store.write(date, "shown.ndjson", ndjson(shown));
  for (const [table, schema] of Object.entries(SCHEMAS)) await store.write(date, `schema-${table}.json`, JSON.stringify(schema, null, 1));
  const manifest = { date, since, trips: trips.length, opinions: opinions.length, swipes: swipes.length, shown: shown.length, vectors: matrix !== null, photos: photos !== null };
  await store.write(date, "manifest.json", JSON.stringify(manifest, null, 1));
  log.info({ ...manifest, written: `${store.location}${store.location.endsWith("/") ? "" : "/"}${date}/` }, "recommendation data exported");
} catch (error) {
  log.warn({ err: error instanceof Error ? error.message : String(error) }, "the export failed");
  exitCode = 1;
} finally {
  await db.close();
}
process.exit(exitCode);
