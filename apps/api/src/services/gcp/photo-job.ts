import type { MediaItem } from "@trippr/contracts";
import { modelUrl, pool, postJson, Spend, SpendCapReached, type TokenSource, type VertexConfig } from "./vertex";

/**
 * The photo-embedding job (`pnpm photo-embeddings`): every swipe card's photos through Vertex AI's multimodal embedding
 * model, averaged into one vector per activity, for the learned model's photo features (services/recommend/photos.ts).
 * Everything that touches the network is passed in, so the tests run it with fakes.
 */

export interface PhotoJobDeps {
  /** Every visible activity, by trip. */
  targets: () => Promise<{ tripId: string; activityIds: string[] }[]>;
  /** The card's photos and clips (cached in the graph, looked up on Wikimedia Commons when missing). */
  media: (tripId: string, ids: string[]) => Promise<Record<string, MediaItem[]>>;
  /** The image's bytes and type, or null when it is too big, not an image or cannot be fetched. */
  fetchImage: (url: string) => Promise<{ bytes: Buffer; type: string } | null>;
  embed: (image: { bytes: Buffer; type: string }) => Promise<Float32Array>;
  spend: Spend;
  /** USD per image embedded (list price; only used for the spend estimate and cap). */
  pricePerImage: number;
  log: { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void };
}

export interface PhotoJobOptions {
  photosPerPlace: number;
  concurrency: number;
  /** Stop after this many activities (0 = all): for a cheap first run. */
  maxPlaces: number;
  /** Media lookups per chunk of activities before giving up on the rest (the media service has a time budget per call). */
  mediaRounds: number;
  /** Find the photos and count them, embed nothing: `photos` is what a real run would embed. */
  dryRun: boolean;
}

export const DEFAULT_PHOTO_JOB: PhotoJobOptions = { photosPerPlace: 3, concurrency: 6, maxPlaces: 0, mediaRounds: 3, dryRun: false };

export interface PhotoJobResult {
  ids: string[];
  vectors: Float32Array[];
  photos: number;
  places: number;
  withoutPhotos: number;
  failedPhotos: number;
  spent: number;
  stoppedByCap: boolean;
}

/** The still images a card shows: photos, and the posters of clips. */
export function imageUrls(items: readonly MediaItem[], max: number): string[] {
  const urls: string[] = [];
  for (const item of items) {
    const url = item.kind === "image" ? item.url : item.kind === "video" ? item.poster : item.poster ?? null;
    if (url && !urls.includes(url)) urls.push(url);
    if (urls.length >= max) break;
  }
  return urls;
}

export async function runPhotoJob(deps: PhotoJobDeps, partial: Partial<PhotoJobOptions> = {}): Promise<PhotoJobResult> {
  const options = { ...DEFAULT_PHOTO_JOB, ...partial };
  const groups = await deps.targets();
  const work: { tripId: string; id: string }[] = [];
  for (const g of groups) for (const id of g.activityIds) work.push({ tripId: g.tripId, id });
  const limited = options.maxPlaces > 0 ? work.slice(0, options.maxPlaces) : work;

  // The photos of each activity, a chunk at a time per trip, retrying what the media service had no time for.
  const urls = new Map<string, string[]>();
  const byTrip = new Map<string, string[]>();
  for (const w of limited) byTrip.set(w.tripId, [...(byTrip.get(w.tripId) ?? []), w.id]);
  for (const [tripId, ids] of byTrip) {
    for (let i = 0; i < ids.length; i += 40) {
      let pending = ids.slice(i, i + 40);
      for (let round = 0; round < options.mediaRounds && pending.length; round++) {
        const found = await deps.media(tripId, pending);
        for (const id of pending) {
          const list = imageUrls(found[id] ?? [], options.photosPerPlace);
          if (list.length) urls.set(id, list);
        }
        pending = pending.filter((id) => !urls.has(id));
      }
    }
    deps.log.info({ tripId, activities: ids.length, withPhotos: ids.filter((id) => urls.has(id)).length }, "photos found");
  }

  const result: PhotoJobResult = { ids: [], vectors: [], photos: 0, places: limited.length, withoutPhotos: 0, failedPhotos: 0, spent: 0, stoppedByCap: false };
  const items = limited.filter((w) => urls.has(w.id));
  result.withoutPhotos = limited.length - items.length;
  if (options.dryRun) {
    result.photos = items.reduce((n, w) => n + urls.get(w.id)!.length, 0);
    return result;
  }
  const out = new Map<string, Float32Array>();
  await pool(
    items,
    options.concurrency,
    async (w) => {
      const vectors: Float32Array[] = [];
      for (const url of urls.get(w.id)!) {
        if (result.stoppedByCap) return;
        const image = await deps.fetchImage(url).catch(() => null);
        if (!image) {
          result.failedPhotos++;
          continue;
        }
        try {
          deps.spend.reserve(deps.pricePerImage);
          const v = await deps.embed(image);
          deps.spend.add(deps.pricePerImage);
          vectors.push(v);
          result.photos++;
        } catch (error) {
          if (error instanceof SpendCapReached) {
            result.stoppedByCap = true;
            return;
          }
          result.failedPhotos++;
          deps.log.warn({ activityId: w.id, err: error instanceof Error ? error.message : String(error) }, "a photo could not be embedded");
        }
      }
      if (!vectors.length) return;
      const mean = new Float32Array(vectors[0]!.length);
      for (const v of vectors) for (let i = 0; i < mean.length; i++) mean[i] = mean[i]! + v[i]! / vectors.length;
      out.set(w.id, mean);
    },
    () => result.stoppedByCap,
  );
  // A stable order, whatever order the embeddings finished in.
  for (const w of limited) {
    const v = out.get(w.id);
    if (v) {
      result.ids.push(w.id);
      result.vectors.push(v);
    }
  }
  result.spent = deps.spend.spent;
  return result;
}

// --- the real network pieces -----------------------------------------------------------------------

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/bmp"]);

/** Fetches an image for embedding: at most `maxBytes`, and only types the embedding model reads. */
export function imageFetcher(options: { userAgent: string; maxBytes?: number; fetchImpl?: typeof fetch; timeoutMs?: number }) {
  const max = options.maxBytes ?? 4 * 1024 * 1024;
  const fetchImpl = options.fetchImpl ?? fetch;
  return async (url: string) => {
    const res = await fetchImpl(url, { headers: { "user-agent": options.userAgent }, signal: AbortSignal.timeout(options.timeoutMs ?? 20_000) });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!IMAGE_TYPES.has(type)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.length > 0 && bytes.length <= max ? { bytes, type } : null;
  };
}

/** Vertex AI multimodal embeddings for one image. */
export function vertexImageEmbedder(options: { vertex: VertexConfig; model: string; dims: number; token: TokenSource; fetchImpl?: typeof fetch }) {
  const url = modelUrl(options.vertex, options.model, "predict");
  return async (image: { bytes: Buffer; type: string }) => {
    const body = { instances: [{ image: { bytesBase64Encoded: image.bytes.toString("base64"), mimeType: image.type } }], parameters: { dimension: options.dims } };
    const answer = await postJson<{ predictions?: { imageEmbedding?: number[] }[] }>(url, body, { token: options.token, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
    const values = answer.predictions?.[0]?.imageEmbedding;
    if (!values?.length) throw new Error("the embedding answer held no image embedding");
    return Float32Array.from(values);
  };
}
