import { seedResultSchema, type City, type SeedIdeasResult, type SeedPlace, type SeedResult } from "@gadaboo/contracts";
import { api, upload } from "./api";
import { prepareUploads } from "./image-resize";

/**
 * Starting a trip from a link or a screenshot (spec feature 5). The landing page, /start and /share send what the
 * person has to POST /seed; the answer is kept in this tab while the new-trip wizard opens with it filled in, and
 * after setup its places become ideas on the trip (POST /trips/:id/seed).
 */

/** What someone gives Gadaboo to start from. */
export interface SeedSource {
  /** A pasted link, a caption or a list. */
  text?: string;
  /** A link on its own (a share target sends it apart from the text). */
  url?: string | null;
  /** One screenshot or PDF. */
  file?: File | null;
}

const URL_ONLY = /^https?:\/\/\S+$/i;

/** The JSON body for POST /seed: a lone link goes as `url`, anything else as `text`. Null when there's nothing. */
export function seedBodyFor(source: SeedSource): { url?: string; text?: string } | null {
  const text = source.text?.trim() ?? "";
  const url = source.url?.trim() || (URL_ONLY.test(text) ? text : "");
  const rest = text === url ? "" : text;
  if (!url && !rest) return null;
  return { ...(url ? { url } : {}), ...(rest ? { text: rest.slice(0, 4000) } : {}) };
}

/** Reads a link, text or file into a SeedResult. Photos are made smaller first, like every upload. */
export async function readSeed(source: SeedSource): Promise<SeedResult> {
  if (source.file) {
    const [file] = await prepareUploads([source.file]);
    const form = new FormData();
    form.append("file", file!, file!.name);
    const body = seedBodyFor({ ...source, file: null });
    if (body?.text) form.append("text", body.text);
    if (body?.url) form.append("url", body.url);
    return upload<SeedResult>("/seed", form);
  }
  const body = seedBodyFor(source);
  if (!body) throw new Error("Paste a link, or choose a screenshot.");
  return api<SeedResult>("/seed", { method: "POST", body });
}

// --- keeping a seed while the wizard and setup run ----------------------------------------------------------

const SEED_KEY = "gadaboo.seed";
const ideasKey = (tripId: string) => `gadaboo.seed-ideas.${tripId}`;

function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  try {
    const raw = session()?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    if (value === null) session()?.removeItem(key);
    else session()?.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the wizard just opens empty */
  }
}

/** Keeps a seed for the new-trip wizard in this tab. */
export const saveSeed = (seed: SeedResult) => writeJson(SEED_KEY, seed);
export const clearSeed = () => writeJson(SEED_KEY, null);

/** The seed the wizard should start from, if one was kept and still reads as one. */
export function loadSeed(): SeedResult | null {
  const parsed = seedResultSchema.safeParse(readJson(SEED_KEY));
  return parsed.success ? (parsed.data as unknown as SeedResult) : null;
}

/** The places to add once a new trip is set up. */
export interface PendingIdeas {
  places: SeedPlace[];
  more: SeedPlace[];
  url: string | null;
}

export const ideasFrom = (seed: SeedResult): PendingIdeas | null => (seed.places.length || seed.more.length ? { places: seed.places, more: seed.more, url: seed.url } : null);

export function savePendingIdeas(tripId: string, ideas: PendingIdeas) {
  writeJson(ideasKey(tripId), ideas);
}

/** The places waiting for this trip's setup to finish; taken once. */
export function takePendingIdeas(tripId: string): PendingIdeas | null {
  const value = readJson(ideasKey(tripId)) as PendingIdeas | null;
  writeJson(ideasKey(tripId), null);
  return value && Array.isArray(value.places) && Array.isArray(value.more) ? value : null;
}

/** Adds a seed's places to the trip as ideas (the rest of a long list waits in the inbox). */
export const addSeedIdeas = (tripId: string, ideas: PendingIdeas) =>
  api<SeedIdeasResult>(`/trips/${tripId}/seed`, { method: "POST", body: { places: ideas.places, more: ideas.more, ...(ideas.url ? { url: ideas.url } : {}) } });

/** "10 places will become ideas on the trip, and 5 more will wait in the inbox." */
export function seedPlacesLine(ideas: Pick<PendingIdeas, "places" | "more">): string {
  const n = ideas.places.length;
  const first = n ? (n === 1 ? "1 place will become an idea on the trip" : `${n} places will become ideas on the trip`) : "";
  const more = ideas.more.length ? `${ideas.more.length} more will wait in the inbox` : "";
  return `${[first, more].filter(Boolean).join(", and ")}.`.replace(/^./, (c) => c.toUpperCase());
}

/** "Added 3 ideas from your link. 2 places are waiting in the inbox." */
export function seedIdeasLine(result: SeedIdeasResult): string {
  const added = result.added ? `Added ${result.added} idea${result.added === 1 ? "" : "s"} from your link.` : "No new ideas from your link.";
  const waiting = result.waiting ? ` ${result.waiting} ${result.waiting === 1 ? "place is" : "places are"} waiting in the inbox.` : "";
  return `${added}${waiting}`;
}

// --- filling in the wizard ----------------------------------------------------------------------------------

export interface SeedPrefill {
  name: string;
  cities: City[];
  notes: string;
  /** Places as must-do rows: a city and a title. Without a date they become ideas instead. */
  mustDos: { city: City | null; title: string }[];
}

/** The wizard's answers a seed fills in. Must-dos are the places whose city is one of the trip's. */
export function seedPrefill(seed: SeedResult): SeedPrefill {
  const byCode = new Map(seed.cities.map((c) => [c.code, c]));
  const name = seed.title ?? (seed.cities.length ? `${seed.cities.map((c) => c.name).slice(0, 2).join(" and ")} trip` : seed.country ? `${seed.country.name} trip` : "");
  const days = seed.suggestedDays ? `About ${seed.suggestedDays} day${seed.suggestedDays === 1 ? "" : "s"}.` : "";
  const notes = [seed.notes, days].filter(Boolean).join(" ").slice(0, 500);
  return {
    name: name.slice(0, 80),
    cities: seed.cities.slice(0, 12),
    notes,
    mustDos: seed.places.filter((p) => p.cityCode && byCode.has(p.cityCode)).map((p) => ({ city: byCode.get(p.cityCode!) ?? null, title: p.name })),
  };
}
