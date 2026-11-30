import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Where the offline jobs write their results: a local folder or gs://bucket/prefix, in dated folders
 * (<location>/<YYYY-MM-DD>/<file>) like the pipeline's bundles, so the same readers (openStore) find them.
 */
export interface OutputStore {
  readonly location: string;
  write(date: string, file: string, data: Buffer | string): Promise<string>;
}

interface GcsBucket {
  file(name: string): { save(data: Buffer | string, options?: { contentType?: string; resumable?: boolean }): Promise<unknown> };
}

const contentTypeOf = (file: string) =>
  file.endsWith(".json") ? "application/json" : file.endsWith(".md") ? "text/markdown" : file.endsWith(".ndjson") ? "application/x-ndjson" : "application/octet-stream";

export async function openOutput(location: string, loadBucket?: (name: string) => Promise<GcsBucket>): Promise<OutputStore> {
  const m = /^gs:\/\/([^/]+)\/?(.*)$/.exec(location);
  if (!m) {
    return {
      location,
      async write(date, file, data) {
        const path = join(location, date, file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, data);
        return path;
      },
    };
  }
  const [, bucketName, rawPrefix] = m;
  const prefix = rawPrefix ? `${rawPrefix.replace(/\/+$/, "")}/` : "";
  const bucket = await (loadBucket ?? loadGcsBucket)(bucketName!);
  return {
    location: `gs://${bucketName}/${prefix}`,
    async write(date, file, data) {
      const name = `${prefix}${date}/${file}`;
      await bucket.file(name).save(data, { contentType: contentTypeOf(file), resumable: false });
      return `gs://${bucketName}/${name}`;
    },
  };
}

async function loadGcsBucket(name: string): Promise<GcsBucket> {
  const pkg = "@google-cloud/storage";
  const mod = (await import(/* @vite-ignore */ pkg)) as { Storage: new () => { bucket(name: string): GcsBucket } };
  return new mod.Storage().bucket(name);
}
