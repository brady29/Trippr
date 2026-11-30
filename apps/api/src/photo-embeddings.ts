/**
 * Photo vectors for the learned ranking: every swipe card's photos through Vertex AI's multimodal embedding model,
 * averaged per activity and written as a dated run (photo-vectors.json, ids.json, vectors.f32) that the API loads when
 * PHOTO_VECTORS_LOCATION points at the same place. Run from the recommend-gcp workflow, or by hand:
 *
 *   pnpm photo-embeddings --dry-run                      # find the photos and print what a run would cost; embeds nothing
 *   pnpm photo-embeddings --out gs://BUCKET/photo-vectors --max-usd 20
 *
 * Options: --trip ID, --max-places N (0 = all), --photos-per-place 3, --dims 256 (128, 256, 512 or 1408), --max-usd 20 (the
 * job stops before going over), --concurrency 6, --date YYYY-MM-DD (the run's folder; today by default), --out LOCATION
 * (default PHOTO_VECTORS_LOCATION).
 * Env: the database (as the API), GCP_PROJECT_ID, VERTEX_LOCATION (us-central1), PHOTO_EMBED_MODEL (multimodalembedding@001),
 * PHOTO_EMBED_USD_PER_IMAGE (0.0001, check the current Vertex AI price), and GCP_ACCESS_TOKEN or a signed-in gcloud.
 * Exit code 1 when nothing could be embedded or the run could not be written.
 */
import { loadConfig } from "./config";
import { createGraphClient } from "./db";
import { createRepositories } from "./repositories";
import { openOutput } from "./services/gcp/output";
import { imageFetcher, runPhotoJob, vertexImageEmbedder } from "./services/gcp/photo-job";
import { required, Spend, tokenSource } from "./services/gcp/vertex";
import { createMedia } from "./services/media/service";
import { encodePhotoRun } from "./services/recommend/photos";

const log = {
  info: (obj: unknown, msg?: string) => console.log(JSON.stringify({ level: 30, msg, ...(obj as object) })),
  warn: (obj: unknown, msg?: string) => console.warn(JSON.stringify({ level: 40, msg, ...(obj as object) })),
};
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const num = (name: string, fallback: number) => (option(name) !== undefined ? Number(option(name)) : fallback);

const config = loadConfig();
const dryRun = args.includes("--dry-run");
const dims = num("--dims", 256);
const maxUsd = num("--max-usd", 20);
const price = Number(process.env.PHOTO_EMBED_USD_PER_IMAGE ?? 0.0001);
const model = process.env.PHOTO_EMBED_MODEL ?? "multimodalembedding@001";
const out = option("--out") ?? config.PHOTO_VECTORS_LOCATION;
const date = option("--date") ?? new Date().toISOString().slice(0, 10);
if (![128, 256, 512, 1408].includes(dims)) throw new Error("--dims must be 128, 256, 512 or 1408");
if (!dryRun && !out) throw new Error("say where to write the run: --out gs://BUCKET/photo-vectors (or set PHOTO_VECTORS_LOCATION)");

const db = await createGraphClient(config);
let exitCode = 0;
try {
  const repos = createRepositories(db);
  const media = createMedia({ repos, enabled: true, commons: { fetchImpl: fetch, userAgent: config.GEOCODER_USER_AGENT }, log });
  const spend = new Spend(maxUsd);
  const embed = dryRun
    ? async () => new Float32Array(dims)
    : vertexImageEmbedder({
        vertex: { project: required(process.env, "GCP_PROJECT_ID", "the Google Cloud project that pays for Vertex AI"), location: process.env.VERTEX_LOCATION ?? "us-central1" },
        model,
        dims,
        token: tokenSource(),
      });
  const result = await runPhotoJob(
    {
      targets: () => repos.recommend.photoTargets(option("--trip") ?? null),
      media: (tripId, ids) => media.forActivities(tripId, ids),
      fetchImage: imageFetcher({ userAgent: config.GEOCODER_USER_AGENT }),
      embed,
      spend,
      pricePerImage: price,
      log,
    },
    { dryRun, maxPlaces: num("--max-places", 0), photosPerPlace: num("--photos-per-place", 3), concurrency: num("--concurrency", 6) },
  );
  const summary = { places: result.places, withoutPhotos: result.withoutPhotos, photos: result.photos, failedPhotos: result.failedPhotos, vectors: result.ids.length, usd: Math.round(result.spent * 100) / 100, stoppedByCap: result.stoppedByCap };
  if (dryRun) {
    log.info({ ...summary, estimatedUsd: Math.round(result.photos * price * 100) / 100, model, dims }, "dry run: nothing embedded");
  } else if (!result.ids.length) {
    log.warn(summary, "no photo could be embedded");
    exitCode = 1;
  } else {
    const files = encodePhotoRun({ model, ids: result.ids, vectors: result.vectors, photos: result.photos, createdAt: new Date().toISOString() });
    const store = await openOutput(out!);
    for (const [name, data] of Object.entries(files)) await store.write(date, name, data);
    log.info({ ...summary, written: `${store.location}${date}/` }, "photo vectors written");
  }
} catch (error) {
  log.warn({ err: error instanceof Error ? error.message : String(error) }, "photo embeddings failed");
  exitCode = 1;
} finally {
  await db.close();
}
process.exit(exitCode);
