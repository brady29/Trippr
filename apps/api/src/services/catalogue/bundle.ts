import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  BUNDLE_FILES,
  bundleCityCoverSchema,
  bundleEnrichmentSchema,
  bundleHotelSchema,
  bundleManifestSchema,
  bundlePlaceSchema,
  bundleSourceInfoSchema,
  bundleStayUnitSchema,
  STAY_BUNDLE_FILES,
  type BundleCityCover,
  type BundleEnrichment,
  type BundleHotel,
  type BundleManifest,
  type BundlePlace,
  type BundleSourceInfo,
  type BundleStay,
  type BundleStayUnit,
} from "@gadaboo/contracts";

/** Where bundles live: a folder of bundles/<date>/ directories, on disk or in a Cloud Storage bucket. */
export interface BundleStore {
  readonly location: string;
  /** Bundle dates (YYYY-MM-DD) present, oldest first. */
  dates(): Promise<string[]>;
  read(date: string, file: string): Promise<Buffer>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function localStore(root: string): BundleStore {
  return {
    location: root,
    async dates() {
      const entries = await readdir(root, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory() && DATE.test(e.name)).map((e) => e.name).sort();
    },
    read: (date, file) => readFile(join(root, date, file)),
  };
}

/** The slice of @google-cloud/storage this module uses, so the package stays an optional import. */
interface GcsClient {
  bucket(name: string): {
    getFiles(options: { prefix: string; delimiter: string; autoPaginate: boolean }): Promise<[unknown[], unknown, { prefixes?: string[] }?]>;
    file(path: string): { download(): Promise<[Buffer]> };
  };
}

/** gs://bucket/prefix (the prefix is the folder holding the dated bundle folders, default "bundles"). */
export async function gcsStore(uri: string, loadClient?: () => Promise<GcsClient>): Promise<BundleStore> {
  const m = /^gs:\/\/([^/]+)\/?(.*)$/.exec(uri);
  if (!m) throw new Error(`Not a Cloud Storage location: ${uri}`);
  const [, bucketName, rawPrefix] = m;
  const prefix = `${(rawPrefix || "bundles").replace(/\/+$/, "")}/`;
  const client = await (loadClient ?? loadGcs)();
  const bucket = client.bucket(bucketName!);
  return {
    location: `gs://${bucketName}/${prefix}`,
    async dates() {
      const [, , apiResponse] = await bucket.getFiles({ prefix, delimiter: "/", autoPaginate: false });
      return (apiResponse?.prefixes ?? [])
        .map((p) => p.slice(prefix.length).replace(/\/$/, ""))
        .filter((d) => DATE.test(d))
        .sort();
    },
    async read(date, file) {
      const [data] = await bucket.file(`${prefix}${date}/${file}`).download();
      return data;
    },
  };
}

async function loadGcs(): Promise<GcsClient> {
  const name = "@google-cloud/storage";
  try {
    const mod = (await import(/* @vite-ignore */ name)) as { Storage: new () => GcsClient };
    return new mod.Storage();
  } catch (error) {
    throw new Error(`Reading bundles from Cloud Storage needs the ${name} package: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function openStore(location: string): Promise<BundleStore> {
  return location.startsWith("gs://") ? gcsStore(location) : localStore(location);
}

/** The optional stay tables of a bundle (stay_unit and hotels), checked against the manifest's stay section. */
export interface LoadedStay {
  section: BundleStay;
  units: BundleStayUnit[];
  hotels: BundleHotel[];
}

export interface LoadedBundle {
  date: string;
  manifest: BundleManifest;
  places: BundlePlace[];
  sources: BundleSourceInfo[];
  /** LLM enrichment by place id; empty when the bundle has none. */
  enrichment: Map<string, BundleEnrichment>;
  /** Null for bundles written without stay data; they load exactly as before. */
  stay: LoadedStay | null;
  /** City cover photos (city_covers.json); empty when the bundle has none. */
  cityCovers: BundleCityCover[];
}

const jsonLines = (file: Buffer): unknown[] =>
  gunzipSync(file)
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as unknown);

function readStay(manifest: BundleManifest, files: Map<string, Buffer>, known: Set<string>): LoadedStay | null {
  const unitsFile = files.get(STAY_BUNDLE_FILES.units);
  const hotelsFile = files.get(STAY_BUNDLE_FILES.hotels);
  const section = manifest.stay;
  if (!section) {
    if (unitsFile || hotelsFile) throw new Error("the manifest lists stay files but has no stay section");
    return null;
  }
  if (!unitsFile || !hotelsFile) throw new Error("the manifest has a stay section but does not list the stay files");
  const units = jsonLines(unitsFile).map((row) => bundleStayUnitSchema.parse(row));
  const hotels = jsonLines(hotelsFile).map((row) => bundleHotelSchema.parse(row));
  for (const [kind, n] of Object.entries(section.units)) {
    const actual = units.filter((u) => u.unit_kind === kind).length;
    if (actual !== n) throw new Error(`${actual} ${kind} stay units, but the manifest says ${n}`);
  }
  if (units.length !== Object.values(section.units).reduce((a, b) => a + b, 0)) throw new Error("stay units of a kind the manifest does not count");
  if (hotels.length !== section.hotels) throw new Error(`${hotels.length} hotels, but the manifest says ${section.hotels}`);
  if (new Set(units.map((u) => `${u.unit_kind}:${u.unit_id}`)).size !== units.length) throw new Error("stay unit ids are not unique");
  if (new Set(hotels.map((h) => h.id)).size !== hotels.length) throw new Error("hotel ids are not unique");
  const unknown = hotels.flatMap((h) => h.sources.map((s) => s.source)).filter((s) => !known.has(s));
  if (unknown.length) throw new Error(`hotels cite sources missing from sources.json: ${[...new Set(unknown)].join(", ")}`);
  return { section, units, hotels };
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** Read one bundle and check it: manifest valid, checks passed, every file's checksum, rows and counts. Throws why not. */
export async function readBundle(store: BundleStore, date: string): Promise<LoadedBundle> {
  const manifest = bundleManifestSchema.parse(JSON.parse((await store.read(date, BUNDLE_FILES.manifest)).toString("utf8")));
  if (!manifest.checks.passed) {
    const failed = manifest.checks.results.filter((r) => r.status === "fail").map((r) => r.name);
    throw new Error(`its quality checks did not pass (${failed.join(", ") || "unknown"})`);
  }
  const files = new Map<string, Buffer>();
  for (const f of manifest.files) {
    const data = await store.read(date, f.name);
    if (data.length !== f.bytes || sha256(data) !== f.sha256) throw new Error(`${f.name} does not match its checksum in the manifest`);
    files.set(f.name, data);
  }
  const placesFile = files.get(BUNDLE_FILES.places);
  const sourcesFile = files.get(BUNDLE_FILES.sources);
  if (!placesFile || !sourcesFile) throw new Error("the manifest does not list places and sources files");
  const places = gunzipSync(placesFile)
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => bundlePlaceSchema.parse(JSON.parse(line)));
  const sources = (JSON.parse(sourcesFile.toString("utf8")) as unknown[]).map((s) => bundleSourceInfoSchema.parse(s));
  if (places.length !== manifest.counts.places) throw new Error(`${places.length} places, but the manifest says ${manifest.counts.places}`);
  if (new Set(places.map((p) => p.id)).size !== places.length) throw new Error("place ids are not unique");
  const known = new Set(sources.map((s) => s.id));
  const unknown = places.flatMap((p) => p.sources.map((s) => s.source)).filter((s) => !known.has(s));
  if (unknown.length) throw new Error(`places cite sources missing from sources.json: ${[...new Set(unknown)].join(", ")}`);
  return {
    date,
    manifest,
    places,
    sources,
    enrichment: readEnrichment(files.get(BUNDLE_FILES.enrichment), manifest, places),
    stay: readStay(manifest, files, known),
    cityCovers: readCityCovers(files.get(BUNDLE_FILES.cityCovers), manifest, places),
  };
}

/** The optional city covers file, checked against the manifest's covers section. */
function readCityCovers(file: Buffer | undefined, manifest: BundleManifest, places: BundlePlace[]): BundleCityCover[] {
  const section = manifest.covers;
  const withCover = places.filter((p) => p.cover).length;
  if (!section) {
    if (file) throw new Error("the bundle has city covers but the manifest has no covers section");
    if (withCover) throw new Error("places carry covers but the manifest has no covers section");
    return [];
  }
  if (withCover !== section.places) throw new Error(`${withCover} places with a cover, but the manifest says ${section.places}`);
  const covers = file ? (JSON.parse(file.toString("utf8")) as unknown[]).map((c) => bundleCityCoverSchema.parse(c)) : [];
  if (covers.length !== section.cities) throw new Error(`${covers.length} city covers, but the manifest says ${section.cities}`);
  if (new Set(covers.map((c) => c.city_code)).size !== covers.length) throw new Error("a city has two covers");
  return covers;
}

/** The optional enrichment file, checked against the places and the manifest. Nothing here may be an unlabelled AI summary. */
function readEnrichment(file: Buffer | undefined, manifest: BundleManifest, places: BundlePlace[]): Map<string, BundleEnrichment> {
  const out = new Map<string, BundleEnrichment>();
  if (!file) {
    if (manifest.enrichment) throw new Error("the manifest describes enrichment, but the bundle has no enrichment file");
    return out;
  }
  const ids = new Set(places.map((p) => p.id));
  for (const line of gunzipSync(file).toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    const item = bundleEnrichmentSchema.parse(JSON.parse(line));
    if (!ids.has(item.id)) throw new Error(`enrichment for ${item.id}, which is not a place in the bundle`);
    if (out.has(item.id)) throw new Error(`enrichment for ${item.id} appears twice`);
    if (item.summary && !(item.ai && item.provenance.summary_ai && item.ai_label)) {
      throw new Error(`${item.id} has a summary that is not marked as written by AI`);
    }
    out.set(item.id, item);
  }
  if (manifest.enrichment && manifest.enrichment.places !== out.size) {
    throw new Error(`${out.size} enriched places, but the manifest says ${manifest.enrichment.places}`);
  }
  return out;
}

export interface BundleChoice {
  bundle: LoadedBundle | null;
  /** Newer bundles that were passed over, and why. */
  skipped: { date: string; reason: string }[];
}

/** The newest bundle that passed its checks and verifies, or a specific `date`. */
export async function selectBundle(store: BundleStore, date?: string): Promise<BundleChoice> {
  const dates = date ? [date] : (await store.dates()).reverse();
  const skipped: BundleChoice["skipped"] = [];
  for (const d of dates) {
    try {
      return { bundle: await readBundle(store, d), skipped };
    } catch (error) {
      skipped.push({ date: d, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { bundle: null, skipped };
}
