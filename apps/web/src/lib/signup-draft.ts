import type { City } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { storage } from "./api";
import type { HomePlace } from "./home-airports";

/*
 * What someone told the welcome page on the way to an account: where they are based, where the group wants to go,
 * when, and how many are going. It is kept on this device while they sign up (making an account can leave the page
 * and come back), and the new-trip form opens with it filled in. Nothing is sent anywhere until the trip is made.
 */

export interface DraftHome {
  /** The airport picked in "Based out of". */
  airport: { code: string; name: string };
  /** The city it serves: where the trip flies from, and whose country's passport the welcome page shows. */
  city: City;
}

export interface SignupDraft {
  home: DraftHome | null;
  places: HomePlace[];
  /** ISO dates, or "" when not answered. */
  startDate: string;
  latestReturn: string;
  /** How many people are going; null when not answered. */
  travellers: number | null;
  /** When it was last changed, in milliseconds. */
  savedAt: number;
}

export const EMPTY_DRAFT: SignupDraft = { home: null, places: [], startDate: "", latestReturn: "", travellers: null, savedAt: 0 };

// Storage keys keep the app's first name on purpose (see the rename notes): the data on people's devices stays put.
const KEY = "trippr.signup-draft";
/** A draft older than this is someone else's afternoon: the form opens empty. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_PLACES = 8;
export const MAX_TRAVELLERS = 20;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isCity = (c: unknown): c is City => {
  const v = c as Partial<City> | null;
  return Boolean(v && typeof v.code === "string" && typeof v.name === "string" && typeof v.countryIso === "string" && typeof v.countryName === "string" && Number.isFinite(v.lat) && Number.isFinite(v.lon));
};
const isPlace = (p: unknown): p is HomePlace => {
  const v = p as { kind?: string; city?: unknown; country?: { iso?: unknown; name?: unknown } } | null;
  if (v?.kind === "city") return isCity(v.city);
  return v?.kind === "country" && typeof v.country?.iso === "string" && typeof v.country?.name === "string";
};

/** Whether the draft says anything at all. */
export const hasAnswers = (d: SignupDraft) => Boolean(d.home || d.places.length || d.startDate || d.latestReturn || d.travellers);

/** Reads a stored draft, keeping only what still looks right; null when there is nothing worth keeping. */
export function parseDraft(raw: string | null, now = Date.now()): SignupDraft | null {
  if (!raw) return null;
  let v: Partial<SignupDraft>;
  try {
    v = JSON.parse(raw) as Partial<SignupDraft>;
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const savedAt = typeof v.savedAt === "number" ? v.savedAt : 0;
  if (now - savedAt > KEEP_MS) return null;
  const home = v.home && typeof v.home.airport?.code === "string" && typeof v.home.airport?.name === "string" && isCity(v.home.city) ? v.home : null;
  const startDate = typeof v.startDate === "string" && ISO_DATE.test(v.startDate) ? v.startDate : "";
  const latestReturn = typeof v.latestReturn === "string" && ISO_DATE.test(v.latestReturn) ? v.latestReturn : "";
  const travellers = typeof v.travellers === "number" && Number.isInteger(v.travellers) && v.travellers >= 1 && v.travellers <= MAX_TRAVELLERS ? v.travellers : null;
  const draft: SignupDraft = { home, places: Array.isArray(v.places) ? v.places.filter(isPlace).slice(0, MAX_PLACES) : [], startDate, latestReturn, travellers, savedAt };
  return hasAnswers(draft) ? draft : null;
}

export const loadDraft = (): SignupDraft | null => parseDraft(storage.get(KEY));

/** Keeps the draft on this device; an empty one is forgotten. */
export function saveDraft(draft: SignupDraft, now = Date.now()) {
  storage.set(KEY, hasAnswers(draft) ? JSON.stringify({ ...draft, savedAt: now }) : null);
}

export const clearDraft = () => storage.set(KEY, null);

/**
 * Takes the draft off this device and hands it back, or null when it is gone. When the browser has Web Locks, it
 * does this under a lock that every tab of the app shares, so if two tabs both loaded the draft, only one of them gets
 * it (and only one makes a trip from it). Without Web Locks it reads and clears in one step, which narrows the window
 * to almost nothing.
 */
export async function claimDraft(): Promise<SignupDraft | null> {
  const take = () => {
    const draft = loadDraft();
    if (draft) clearDraft();
    return draft;
  };
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return take();
  return locks.request(`${KEY}.claim`, take);
}

/** With no start date given, the first trip starts this many days out: far enough to plan, near enough to feel real. */
export const PENCILLED_LEAD_DAYS = 56;
/** With only "home by" given, the pencilled start is this many days before it (or today, when that is sooner). */
const PENCILLED_LENGTH_DAYS = 14;

/**
 * The dates the first trip is made with: the ones given, or, when the start was left empty, a start Gadaboo pencils
 * in (PENCILLED_LEAD_DAYS out, or two weeks before "home by" when that comes first, never before today). `pencilled`
 * says the start was picked here, so the page can say so; the group changes it on the trip. `today` is the person's
 * own date as an ISO string.
 */
export function autoPlanDates(draft: Pick<SignupDraft, "startDate" | "latestReturn">, today: string): { startDate: string; latestReturn: string; pencilled: boolean } {
  if (draft.startDate) return { startDate: draft.startDate, latestReturn: draft.latestReturn, pencilled: false };
  let start = addDays(today, PENCILLED_LEAD_DAYS);
  if (draft.latestReturn && draft.latestReturn < start) {
    const before = addDays(draft.latestReturn, -PENCILLED_LENGTH_DAYS);
    start = before > today ? before : today;
  }
  return { startDate: start, latestReturn: draft.latestReturn, pencilled: true };
}

/**
 * Whether the welcome page's answers are enough for Gadaboo to make the first trip and start planning it straight
 * after sign-up, without the new-trip form: somewhere to go, and a start date that hasn't passed (with "home by", if
 * given, on or after it). Dates left empty are pencilled in (autoPlanDates). `today` is the person's own date as an
 * ISO string. Anything less opens the form instead.
 */
export function canAutoPlan(draft: SignupDraft | null, today: string): draft is SignupDraft {
  if (!draft || !draft.places.length) return false;
  const { startDate, latestReturn } = autoPlanDates(draft, today);
  if (startDate < today) return false;
  return !latestReturn || latestReturn >= startDate;
}

/** "Japan and Lisbon trip": a name for the trip from where it goes, for the new-trip form to start with. */
export function draftTripName(draft: Pick<SignupDraft, "places">): string {
  const names = draft.places.map((p) => (p.kind === "city" ? p.city.name : p.country.name));
  if (!names.length) return "";
  return `${names.length <= 2 ? names.join(" and ") : `${names[0]}, ${names[1]} and more`} trip`.slice(0, 80);
}

/** The draft in a line, for the account step: "From Toronto · Japan, Lisbon · from 3 May 2027 · 4 people". */
export function draftSummary(draft: SignupDraft, formatDate: (iso: string) => string): string[] {
  const parts: string[] = [];
  if (draft.home) parts.push(`From ${draft.home.city.name}`);
  if (draft.places.length) parts.push(draft.places.map((p) => (p.kind === "city" ? p.city.name : p.country.name)).join(", "));
  if (draft.startDate) parts.push(draft.latestReturn && draft.latestReturn > draft.startDate ? `${formatDate(draft.startDate)} to ${formatDate(draft.latestReturn)}` : `From ${formatDate(draft.startDate)}`);
  else if (draft.latestReturn) parts.push(`Home by ${formatDate(draft.latestReturn)}`);
  // No dates: the first trip gets a start pencilled in (autoPlanDates), so the summary says that rather than nothing.
  else if (draft.places.length) parts.push("Dates pencilled in for now");
  if (draft.travellers) parts.push(draft.travellers === 1 ? "Just you" : `${draft.travellers} people`);
  return parts;
}
