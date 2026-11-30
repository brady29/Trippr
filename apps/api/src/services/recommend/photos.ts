import { createHash } from "node:crypto";
import { endianness } from "node:os";
import { z } from "zod";
import { openStore, type BundleStore } from "../catalogue/bundle";
import { unit } from "./core";

/**
 * Photo vectors: one vector per activity, the average of the multimodal embeddings of the photos on its swipe card
 * (`pnpm photo-embeddings`, run on Vertex AI from the recommend-gcp workflow). They live in dated folders next to the
 * pipeline's output (gs://<bucket>/photo-vectors/<date>/), and the API loads the latest one into memory when
 * PHOTO_VECTORS_LOCATION is set. The learned model then compares what a card LOOKS like with the cards a member said yes to.
 */

export const PHOTO_MANIFEST_FILE = "photo-vectors.json";
const IDS_FILE = "ids.json";
const MATRIX_FILE = "vectors.f32";

export const photoManifestSchema = z.object({
  kind: z.literal("trippr-photo-vectors"),
  version: z.literal(1),
  model: z.string().min(1),
  dims: z.number().int().min(2).max(4096),
  count: z.number().int().min(0),
  /** Photos embedded in all (a place's vector averages up to a few). */
  photos: z.number().int().min(0),
  created_at: z.string(),
  ids_file: z.literal(IDS_FILE),
  matrix_file: z.literal(MATRIX_FILE),
  ids_sha256: z.string().length(64),
  matrix_sha256: z.string().length(64),
});
export type PhotoManifest = z.infer<typeof photoManifestSchema>;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** The files of a photo-vector run, ready to write: vectors are made unit length here. */
export function encodePhotoRun(input: { model: string; ids: string[]; vectors: Float32Array[]; photos: number; createdAt: string }): Record<string, Buffer> {
  if (input.ids.length !== input.vectors.length) throw new Error("one vector per id");
  const dims = input.vectors[0]?.length ?? 0;
  const matrix = new Float32Array(input.ids.length * dims);
  input.vectors.forEach((v, i) => {
    if (v.length !== dims) throw new Error(`vector ${i} has ${v.length} dimensions, not ${dims}`);
    matrix.set(unit(v), i * dims);
  });
  const ids = Buffer.from(JSON.stringify({ activity_ids: input.ids }));
  const data = Buffer.from(matrix.buffer, matrix.byteOffset, matrix.byteLength);
  const manifest: PhotoManifest = {
    kind: "trippr-photo-vectors",
    version: 1,
    model: input.model,
    dims: Math.max(dims, 2),
    count: input.ids.length,
    photos: input.photos,
    created_at: input.createdAt,
    ids_file: IDS_FILE,
    matrix_file: MATRIX_FILE,
    ids_sha256: sha256(ids),
    matrix_sha256: sha256(data),
  };
  return { [PHOTO_MANIFEST_FILE]: Buffer.from(JSON.stringify(manifest, null, 1)), [IDS_FILE]: ids, [MATRIX_FILE]: data };
}

export class PhotoMatrix {
  private readonly index: Map<string, number>;
  constructor(
    readonly manifest: PhotoManifest,
    readonly ids: string[],
    private readonly data: Float32Array,
  ) {
    this.index = new Map(ids.map((id, i) => [id, i]));
  }
  get size() {
    return this.ids.length;
  }
  /** The activity's photo vector (unit length), or null when it has none. */
  unitVector(id: string): Float32Array | null {
    const row = this.index.get(id);
    if (row === undefined) return null;
    const d = this.manifest.dims;
    return this.data.subarray(row * d, (row + 1) * d);
  }
}

/** Read and check one run: manifest valid, checksums and sizes right, ids unique, values finite. */
export async function readPhotoRun(store: BundleStore, date: string): Promise<PhotoMatrix> {
  if (endianness() !== "LE") throw new Error("The photo vectors are little-endian float32; this machine is big-endian");
  const manifest = photoManifestSchema.parse(JSON.parse((await store.read(date, PHOTO_MANIFEST_FILE)).toString("utf8")));
  const idsFile = await store.read(date, manifest.ids_file);
  if (sha256(idsFile) !== manifest.ids_sha256) throw new Error(`${manifest.ids_file} does not match its checksum`);
  const matrixFile = await store.read(date, manifest.matrix_file);
  if (sha256(matrixFile) !== manifest.matrix_sha256) throw new Error(`${manifest.matrix_file} does not match its checksum`);
  const ids = z.object({ activity_ids: z.array(z.string().min(1)) }).parse(JSON.parse(idsFile.toString("utf8"))).activity_ids;
  if (ids.length !== manifest.count || new Set(ids).size !== ids.length) throw new Error("the photo vector ids do not match the manifest or repeat");
  if (matrixFile.length !== manifest.count * manifest.dims * 4) throw new Error(`${manifest.matrix_file} has the wrong size`);
  const data = new Float32Array(matrixFile.buffer.slice(matrixFile.byteOffset, matrixFile.byteOffset + matrixFile.length));
  for (let i = 0; i < data.length; i++) if (!Number.isFinite(data[i]!)) throw new Error(`${manifest.matrix_file} holds a value that is not a number`);
  return new PhotoMatrix(manifest, ids, data);
}

export interface PhotoVectors {
  /** The latest run, or null when none is configured or it cannot be read (the model then works without photos). */
  get(): Promise<PhotoMatrix | null>;
}

/** Loads the latest run from `location` and keeps it for `ttlMs`; a failure is logged and retried after a few minutes. */
export function createPhotoVectors(deps: {
  location: string | undefined;
  ttlMs?: number;
  log: { warn(obj: unknown, msg?: string): void; info(obj: unknown, msg?: string): void };
  open?: (location: string) => Promise<BundleStore>;
  now?: () => number;
}): PhotoVectors {
  const ttl = deps.ttlMs ?? 60 * 60_000;
  const now = deps.now ?? Date.now;
  let cached: { at: number; matrix: PhotoMatrix | null; ok: boolean } | null = null;
  let loading: Promise<PhotoMatrix | null> | null = null;

  async function load(): Promise<PhotoMatrix | null> {
    const store = await (deps.open ?? openStore)(deps.location!);
    const dates = await store.dates();
    const latest = dates.at(-1);
    if (!latest) return null;
    const matrix = await readPhotoRun(store, latest);
    deps.log.info({ date: latest, count: matrix.size, dims: matrix.manifest.dims, model: matrix.manifest.model }, "photo vectors loaded");
    return matrix;
  }

  return {
    async get() {
      if (!deps.location) return null;
      if (cached && now() - cached.at < (cached.ok ? ttl : 5 * 60_000)) return cached.matrix;
      loading ??= load()
        .then((matrix) => {
          cached = { at: now(), matrix, ok: true };
          return matrix;
        })
        .catch((error: unknown) => {
          deps.log.warn({ err: error instanceof Error ? error.message : String(error), location: deps.location }, "the photo vectors could not be read");
          cached = { at: now(), matrix: cached?.matrix ?? null, ok: false };
          return cached.matrix;
        })
        .finally(() => {
          loading = null;
        });
      return loading;
    },
  };
}
