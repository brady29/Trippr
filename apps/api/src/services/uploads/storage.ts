import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { Config } from "../../config";
import type { GraphClient } from "../../db/graph";
import { nowIso } from "../../ids";
import { uploadsRepository, type StoredUpload } from "../../repositories/uploads";
import { cleanImage } from "./image";

/**
 * Files Gadaboo keeps for a trip (chat photos, feature 7). Most uploads are never kept: they go to Gemini as
 * inlineData and are dropped. Kept files go to the private bucket UPLOADS_BUCKET under trips/<tripId>/<uuid>.<ext>,
 * with an (:Upload) node saying which trip they belong to. GET /files/:id checks trip membership and answers with a
 * short-lived signed URL.
 *
 * Without a bucket (development and tests) the bytes go to UPLOADS_DIR, and the signed URL is this API's own
 * /files/:id/raw, signed with an HMAC of APP_JWT_SECRET. In production there's no local folder unless UPLOADS_DIR is
 * set, since Cloud Run's disk doesn't last.
 */

export type { StoredUpload } from "../../repositories/uploads";

export interface SignedUrl {
  url: string;
  expiresAt: string;
}

export interface FileStore {
  where: "bucket" | "local";
  /** Keeps `bytes` for the trip. */
  save(input: { tripId: string; by: string; bytes: Buffer; contentType: string; ext: string }): Promise<StoredUpload>;
  find(id: string): Promise<StoredUpload | null>;
  /** A URL anyone holding it can read the file at, until it expires. `apiBase` is this API's public address. */
  signedUrl(file: StoredUpload, options: { apiBase: string; ttlSeconds?: number }): Promise<SignedUrl>;
  /** The bytes, for /files/:id/raw (local folder only); null when the signature is wrong or expired. */
  readSigned(id: string, exp: string, sig: string): Promise<{ file: StoredUpload; bytes: Buffer } | null>;
  remove(id: string): Promise<void>;
  /** Removes the bytes of every file kept for a trip (its folder in the bucket or the local folder). */
  removeTrip(tripId: string): Promise<void>;
}

/** The slice of @google-cloud/storage this module uses. */
export interface GcsUploadsClient {
  bucket(name: string): {
    deleteFiles(options: { prefix: string; force: boolean }): Promise<unknown>;
    file(path: string): {
      save(data: Buffer, options: { contentType: string; resumable: boolean; metadata?: Record<string, unknown> }): Promise<unknown>;
      getSignedUrl(options: { version: "v4"; action: "read"; expires: number }): Promise<[string]>;
      delete(options?: { ignoreNotFound: boolean }): Promise<unknown>;
    };
  };
}

/** How long a signed URL works. */
export const SIGNED_URL_SECONDS = 5 * 60;

const EXT = /^[a-z0-9]{1,5}$/;

export interface FileStoreOptions {
  db: GraphClient;
  secret: string;
  bucket?: { name: string; client: GcsUploadsClient } | null;
  dir?: string | null;
  now?: () => number;
}

export function createFileStore({ db, secret, bucket, dir, now = Date.now }: FileStoreOptions): FileStore | null {
  if (!bucket && !dir) return null;
  const repo = uploadsRepository(db);
  const key = createHmac("sha256", secret).update("gadaboo:files").digest();
  const sign = (id: string, exp: number) => createHmac("sha256", key).update(`${id}.${exp}`).digest("base64url");
  const root = dir ? resolve(dir) : null;
  const local = (path: string) => {
    const full = resolve(root!, path);
    if (!full.startsWith(root! + sep)) throw new Error("Bad upload path");
    return full;
  };

  return {
    where: bucket ? "bucket" : "local",
    async save({ tripId, by, bytes, contentType, ext }) {
      if (!EXT.test(ext)) throw new Error(`Bad file extension: ${ext}`);
      const id = randomUUID();
      const path = `trips/${encodeURIComponent(tripId)}/${id}.${ext}`;
      if (bucket) {
        await bucket.client.bucket(bucket.name).file(path).save(bytes, { contentType, resumable: false, metadata: { cacheControl: "private, max-age=300" } });
      } else {
        await mkdir(dirname(local(path)), { recursive: true });
        await writeFile(local(path), bytes);
      }
      const file: StoredUpload = { id, tripId, path, contentType, bytes: bytes.length, createdBy: by, createdAt: nowIso() };
      await repo.create(file);
      return file;
    },
    find: (id) => repo.get(id),
    async signedUrl(file, { apiBase, ttlSeconds = SIGNED_URL_SECONDS }) {
      const expires = now() + ttlSeconds * 1000;
      if (bucket) {
        const [url] = await bucket.client.bucket(bucket.name).file(file.path).getSignedUrl({ version: "v4", action: "read", expires });
        return { url, expiresAt: new Date(expires).toISOString() };
      }
      const exp = Math.floor(expires / 1000);
      const url = `${apiBase.replace(/\/+$/, "")}/files/${encodeURIComponent(file.id)}/raw?exp=${exp}&sig=${sign(file.id, exp)}`;
      return { url, expiresAt: new Date(exp * 1000).toISOString() };
    },
    async readSigned(id, exp, sig) {
      if (bucket || !/^\d{1,12}$/.test(exp)) return null;
      const expected = Buffer.from(sign(id, Number(exp)));
      const given = Buffer.from(sig);
      if (expected.length !== given.length || !timingSafeEqual(expected, given) || Number(exp) * 1000 < now()) return null;
      const file = await repo.get(id);
      if (!file) return null;
      const bytes = await readFile(local(file.path)).catch(() => null);
      return bytes ? { file, bytes } : null;
    },
    async remove(id) {
      const file = await repo.get(id);
      if (!file) return;
      if (bucket) await bucket.client.bucket(bucket.name).file(file.path).delete({ ignoreNotFound: true });
      else await rm(local(file.path), { force: true });
      await repo.remove(id);
    },
    async removeTrip(tripId) {
      const folder = `trips/${encodeURIComponent(tripId)}`;
      if (bucket) await bucket.client.bucket(bucket.name).deleteFiles({ prefix: `${folder}/`, force: true });
      else await rm(local(folder), { recursive: true, force: true });
    },
  };
}

async function loadGcs(): Promise<GcsUploadsClient> {
  const name = "@google-cloud/storage";
  const mod = (await import(/* @vite-ignore */ name)) as { Storage: new () => GcsUploadsClient };
  return new mod.Storage();
}

/** The store the settings ask for: the bucket, a local folder (by default outside production), or none. */
export async function openFileStore(config: Config, db: GraphClient, client?: GcsUploadsClient): Promise<FileStore | null> {
  const dir = config.UPLOADS_DIR ?? (config.NODE_ENV === "production" ? null : join(tmpdir(), "gadaboo-uploads"));
  const bucket = config.UPLOADS_BUCKET ? { name: config.UPLOADS_BUCKET, client: client ?? (await loadGcs()) } : null;
  return createFileStore({ db, secret: config.APP_JWT_SECRET, bucket, dir });
}

/**
 * Keeps a photo for a trip (chat photos, feature 7): cleaned first (upright, at most 2048 px, JPEG, no EXIF).
 * Throws when there's nowhere to keep it.
 */
export async function saveTripImage(store: FileStore, input: { tripId: string; by: string; bytes: Buffer }): Promise<StoredUpload> {
  const clean = await cleanImage(input.bytes);
  return store.save({ tripId: input.tripId, by: input.by, bytes: clean.bytes, contentType: clean.mimeType, ext: "jpg" });
}
