import {
  canUndoInbox,
  hasRole,
  type AcceptBody,
  type ActivitySuggestion,
  type ExpenseSuggestion,
  type InboxItem,
  type InboxLookupState,
  type InboxSource,
  type InboxSuggestion,
  type LegSuggestion,
  type Role,
  type RouteView,
  type StaySuggestion,
  type StopView,
} from "@gadaboo/contracts";
import { classifyLink, CURRENCIES, decimalsOf, formatMoney, urlsIn } from "@gadaboo/rules";
import type { AppContext } from "../../app";
import { AppError, badRequest } from "../../errors";
import { AiLimitError } from "../ai-budget";
import { nowIso } from "../../ids";
import { MemberActionError, normalTitle, type MemberSession, type Pin } from "../members";
import { buildRouteView } from "../route-view";
import { findLinks, htmlToText, previewLinks, type LinkPreview } from "./links";
import { findPlacesWithin, LOOKUP_BUDGET_MS, MAX_LOOKUPS_PER_MESSAGE, type FindOutcome, type LookupCity, type LookupInput } from "./lookup";
import { MAX_BODY_CHARS, type ExtractedItem, type ReaderContext } from "./reader";

export interface Sender {
  id: string;
  name: string | null;
  role: Role | null;
}

export interface Incoming {
  tripId: string;
  source: InboxSource;
  from: string | null;
  fromName: string | null;
  subject: string | null;
  text: string;
  html?: string | null;
  pdfs?: { name: string; base64: string }[];
  /** Photos (receipts, screenshots); only read when Gemini is the reader. */
  images?: NonNullable<import("./reader").ReaderMessage["images"]>;
  /** The trip member who sent it, when known. */
  sender: Sender | null;
  /**
   * What the sender's platform said about a link the message carries (a shared Reel's caption, from Instagram's
   * webhook), used as its title where the link has no preview of its own.
   */
  linkTitles?: Record<string, string>;
  /** False when the sender stands in for someone else (a Telegram group): expenses then wait for whoever paid. */
  payerKnown?: boolean;
  /** Whether the sender is who they say they are (signed in, or SPF/DKIM passed). */
  trusted: boolean;
  /**
   * A photo sent to the agent (feature 15): only tickets and hotel bookings are kept, as pending items the member
   * saves from the agent's "Save as booking" card. Nothing is added straight away, and a photo with no booking in it
   * leaves nothing in the Inbox.
   */
  offer?: boolean;
  /**
   * Items already read somewhere else (the places from a trip started from a link, feature 5): the reader is skipped
   * and nothing is charged here; they go through the same lookup and apply steps as a message's items.
   */
  found?: ExtractedItem[];
  /** How many items get a place lookup (default MAX_LOOKUPS_PER_MESSAGE). */
  maxLookups?: number;
  /**
   * How many items a trusted editor's message adds straight away (default all). The rest wait in the inbox for a
   * person, without a lookup until someone asks for one.
   */
  autoLimit?: number;
  /** What a reader already found in the message (it was read before the trip was known); it isn't read again. */
  read?: ExtractedItem[];
}

/** The note on items past `autoLimit`. */
export const LONG_LIST_NOTE = "Part of a long list. Add it if you want it.";

class ApplyError extends Error {}

const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TAG = /^[a-z0-9][a-z0-9 -]*$/;

const dateTimeOrNull = (v: string | null | undefined) => (v && LOCAL_DATE_TIME.test(v) ? v : null);
const dateOrNull = (v: string | null | undefined) => (v && ISO_DATE.test(v.slice(0, 10)) ? v.slice(0, 10) : null);
const cut = (v: string | null | undefined, max: number) => (v ? v.trim().slice(0, max) || null : null);
const moneyOrNull = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100_000 ? Math.round(v * 100) / 100 : null);
const urlOrNull = (v: string | null | undefined) => {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString().slice(0, 500) : null;
  } catch {
    return null;
  }
};
/** An ASCII id part for a new station hub. */
const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "unnamed";
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(`${a.slice(0, 10)}T00:00:00Z`) - Date.parse(`${b.slice(0, 10)}T00:00:00Z`)) / 86_400_000;
const shortDay = (d: string) =>
  new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });

export const stopLabel = (s: StopView) => `${s.city.name} (stop ${s.order + 1})`;

interface Found {
  id: string;
  suggestion: InboxSuggestion;
  waiting: string | null;
  lookup: boolean;
  /** Past the message's autoLimit: waits for a person whatever the lookup finds. */
  held?: boolean;
}

/** What the inbox uses of the app. */
export type InboxContext = Pick<AppContext, "repos" | "inboxReader" | "log" | "lookupModel" | "notify" | "places" | "members" | "ai">;

/**
 * Reads inbox messages into suggestions and applies them. Applying is a
 * Member action as the person responsible, so the same validation, role
 * checks, version locking and live updates apply as when someone adds the
 * ticket by hand. `linkPreviews` asks TikTok and YouTube about the links in a
 * message; null (off) keeps the links alone.
 */
export function createInbox(ctx: InboxContext, options: { linkPreviews: typeof fetch | null }) {
  const { repos } = ctx;

  /** The Current route as the trip sees it, whoever sent the message (they may not be a member). */
  async function currentView(tripId: string): Promise<RouteView | null> {
    const id = await repos.trips.currentRouteId(tripId);
    const stored = id ? await repos.routes.load(id) : null;
    return stored ? buildRouteView(stored, "owner") : null;
  }

  async function readerContext(tripId: string, view: RouteView | null): Promise<ReaderContext> {
    const cities = await repos.cities.search("", 200);
    const trip = view ? null : await repos.trips.get(tripId);
    // The route's own cities first: the 200 biggest need not include them now that there are more than 200 cities.
    const onRoute = (view?.stops ?? []).map((s) => ({ code: s.city.code, name: s.city.name, countryName: s.country.name }));
    const listed = new Set(onRoute.map((c) => c.code));
    return {
      cities: [...new Map(onRoute.map((c) => [c.code, c])).values(), ...cities.filter((c) => !listed.has(c.code)).map((c) => ({ code: c.code, name: c.name, countryName: c.countryName }))],
      stops: view?.stops.map((s) => ({ code: s.city.code, name: s.city.name, arrive: s.arrive, depart: s.depart })) ?? [],
      travellers: view?.trip.travellers ?? trip?.travellers ?? 1,
      today: nowIso().slice(0, 10),
    };
  }

  function toSuggestion(ex: ExtractedItem, known: Set<string>, links: LinkPreview[]): InboxSuggestion | null {
    const code = (c: string | null | undefined) => {
      const upper = c?.trim().toUpperCase() ?? "";
      return known.has(upper) ? upper : null;
    };
    const iata = (c: string | null | undefined) => (c && /^[A-Za-z]{3}$/.test(c.trim()) ? c.trim().toUpperCase() : null);
    if (ex.kind === "leg" && ex.leg) {
      const l = ex.leg;
      return {
        kind: "leg",
        mode: l.mode,
        status: l.status,
        fromCityCode: code(l.fromCityCode),
        toCityCode: code(l.toCityCode),
        fromName: cut(l.fromName, 120),
        toName: cut(l.toName, 120),
        fromAirport: l.mode === "flight" ? iata(l.fromAirport) : null,
        toAirport: l.mode === "flight" ? iata(l.toAirport) : null,
        operator: cut(l.operator, 80),
        number: cut(l.number, 40),
        departAt: dateTimeOrNull(l.departAt),
        arriveAt: dateTimeOrNull(l.arriveAt),
        pricePerPersonCad: moneyOrNull(l.pricePerPersonCad),
        bookingRef: cut(l.bookingRef, 80),
        seat: cut(l.seat, 40),
      };
    }
    if (ex.kind === "stay" && ex.stay) {
      const s = ex.stay;
      return {
        kind: "stay",
        status: s.status,
        hotelName: cut(s.hotelName, 120) ?? "Hotel",
        cityCode: code(s.cityCode),
        areaName: cut(s.areaName, 80),
        checkIn: dateOrNull(s.checkIn),
        checkOut: dateOrNull(s.checkOut),
        rooms: s.rooms && s.rooms >= 1 && s.rooms <= 10 ? s.rooms : null,
        perNightCad: moneyOrNull(s.perNightCad),
        url: urlOrNull(s.url),
        bookingRef: cut(s.bookingRef, 80),
      };
    }
    if (ex.kind === "activity" && ex.activity) {
      const a = ex.activity;
      const url = urlOrNull(a.url);
      return {
        kind: "activity",
        title: cut(a.title, 120) ?? "Idea",
        cityCode: code(a.cityCode),
        url,
        tags: [...new Set(a.tags.map((t) => t.trim().toLowerCase().slice(0, 24)).filter((t) => TAG.test(t)))].slice(0, 8),
        costCad: moneyOrNull(a.costCad),
        note: cut(a.note, 240),
        thumbnailUrl: links.find((l) => l.url === url)?.thumbnailUrl ?? null,
      };
    }
    if (ex.kind === "expense" && ex.expense) {
      const e = ex.expense;
      const currency = e.currency.trim().toUpperCase().slice(0, 3);
      const amount = Math.round(e.total * 10 ** decimalsOf(currency));
      if (!Number.isFinite(amount) || amount <= 0) return null;
      return {
        kind: "expense",
        title: cut(e.title, 100) ?? "Expense",
        amount,
        currency,
        date: dateOrNull(e.date),
        category: e.category,
        note: cut(e.note, 240),
      };
    }
    return null;
  }

  /** The stop a suggestion belongs to: same city, closest arrival date. */
  function matchStop(view: RouteView | null, s: InboxSuggestion, override?: AcceptBody): StopView | null {
    if (!view || s.kind === "expense") return null;
    if (override?.stopId) return view.stops.find((st) => st.id === override.stopId) ?? null;
    const city = s.kind === "leg" ? s.toCityCode : s.cityCode;
    const date = s.kind === "leg" ? (s.arriveAt ?? s.departAt) : s.kind === "stay" ? s.checkIn : null;
    const candidates = view.stops.filter((st) => st.city.code === city);
    if (candidates.length <= 1 || !date) return candidates[0] ?? null;
    return [...candidates].sort((a, b) => daysBetween(a.arrive, date) - daysBetween(b.arrive, date))[0]!;
  }

  function waitingNote(s: InboxSuggestion, target: StopView | null, cityName: (code: string | null) => string | null): string | null {
    if (s.kind === "activity") return s.cityCode ? null : "Which city is this in? Pick one to add it.";
    if (s.kind === "expense") return s.currency in CURRENCIES ? null : `Gadaboo doesn't know the currency ${s.currency}. Record it on the Expenses page.`;
    if (target) return null;
    const city = cityName(s.kind === "leg" ? s.toCityCode : s.cityCode);
    return `${city ?? "This place"} isn't on the current route. Pick a stop to add it to.`;
  }

  async function hubFor(side: "from" | "to", s: LegSuggestion): Promise<{ kind: "station" | "airport"; id: string }> {
    const cityCode = side === "from" ? s.fromCityCode : s.toCityCode;
    const name = side === "from" ? s.fromName : s.toName;
    const airport = side === "from" ? s.fromAirport : s.toAirport;
    const city = cityCode ? await repos.cities.get(cityCode) : null;
    if (s.mode === "flight") {
      if (!airport) throw new ApplyError(`Couldn't tell which airport the flight ${side === "from" ? "leaves from" : "lands at"}.`);
      const known = await repos.explorer.getHubs([airport]);
      if (known.get(airport)?.kind === "airport") return { kind: "airport", id: airport };
      const hub = await repos.inbox.ensureHub({
        hubId: airport,
        kind: "airport",
        code: airport,
        name: name ?? `${city?.name ?? airport} airport (${airport})`,
        cityCode: city?.code ?? null,
        cityName: city?.name ?? null,
        lat: city?.lat ?? null,
        lon: city?.lon ?? null,
      });
      return { kind: hub.kind, id: hub.hubId };
    }
    if (!city) throw new ApplyError(`Couldn't tell where the ${side === "from" ? "journey starts" : "journey ends"}.`);
    const stations = await repos.explorer.searchHubs({ q: "", city: city.code, kind: "station", limit: 50 });
    const wanted = normalTitle(name);
    const named = wanted
      ? stations.find((h) => {
          const known = normalTitle(h.name);
          return known !== "" && (known.includes(wanted) || wanted.includes(known));
        })
      : undefined;
    if (named) return { kind: "station", id: named.id };
    if (!wanted && stations[0]) return { kind: "station", id: stations[0].id };
    const label = name ?? `${city.name} station`;
    const hub = await repos.inbox.ensureHub({
      hubId: `stn-${slug(label)}`,
      kind: "station",
      code: null,
      name: label,
      cityCode: city.code,
      cityName: city.name,
      lat: city.lat,
      lon: city.lon,
    });
    return { kind: hub.kind, id: hub.hubId };
  }

  async function addLeg(session: MemberSession, stop: StopView, s: LegSuggestion): Promise<{ note: string; legId: string | null }> {
    const before = new Set(stop.legs.map((l) => l.id));
    const from = await hubFor("from", s);
    const to = await hubFor("to", s);
    const added = await session.addLeg(
      stop.id,
      {
        mode: s.mode,
        from,
        to,
        operator: s.operator,
        number: s.number,
        departAt: s.departAt,
        arriveAt: s.arriveAt,
        priceCad: s.pricePerPersonCad,
        status: s.status,
        bookingRef: s.bookingRef,
        seat: s.seat,
      },
      "latest",
    );
    if (added.existed) return { note: `${s.number} is already on ${stopLabel(stop)}.`, legId: null };
    const legId = added.view.stops.find((st) => st.id === stop.id)?.legs.find((l) => !before.has(l.id))?.id ?? null;
    return { note: `Added to ${stopLabel(stop)} as ${s.status}.`, legId };
  }

  async function addStay(
    session: MemberSession,
    stop: StopView,
    s: StaySuggestion,
  ): Promise<{ note: string; hotelId: string | null; previousStatus: StaySuggestion["previousStatus"] }> {
    // A pin from the place lookup only when it was confident; otherwise the hotel waits for one.
    const pinned = s.place?.placeStatus === "placed" && s.place.lat != null && s.place.lon != null;
    const added = await session.setStay(
      stop.id,
      {
        name: s.hotelName,
        areaName: s.areaName ?? "Booked hotels",
        url: s.url ?? s.place?.website ?? null,
        ...(pinned ? { lat: s.place!.lat, lon: s.place!.lon } : {}),
        priceCadPerNight: s.perNightCad,
        priceBasis: "room",
        sleeps: 2,
      },
      {
        status: s.status,
        ...(s.rooms ? { rooms: s.rooms } : {}),
        // A booking keeps the dates on the confirmation, so the route builder can work around them.
        ...(s.status === "booked" && s.checkIn && s.checkOut && s.checkIn < s.checkOut ? { arrive: s.checkIn, depart: s.checkOut } : {}),
      },
      "latest",
    );
    if (added.existed) {
      const kept = added.view.stops.find((st) => st.id === stop.id)?.stays.find((st) => normalTitle(st.hotel.name) === normalTitle(s.hotelName));
      return { note: `${s.hotelName} is already ${kept?.status ?? "booked"} for ${stopLabel(stop)}.`, hotelId: null, previousStatus: null };
    }
    const hotelId = added.view.stops.find((st) => st.id === stop.id)?.stays.find((st) => normalTitle(st.hotel.name) === normalTitle(s.hotelName))?.hotel.id ?? null;
    const previousStatus = stop.stays.find((st) => st.hotel.id === hotelId)?.status ?? null;
    const dates =
      s.checkIn && s.checkOut && (s.checkIn !== stop.arrive || s.checkOut !== stop.depart)
        ? ` The booking is ${shortDay(s.checkIn)} to ${shortDay(s.checkOut)}; the stop is ${shortDay(stop.arrive)} to ${shortDay(stop.depart)}.`
        : "";
    return { note: `Added to ${stopLabel(stop)} as ${s.status}.${dates}`, hotelId, previousStatus };
  }

  const pinNote = (pin: Pin) => (pin === "check" ? " Check the pin on the map." : pin === "not_found" ? " Couldn't find it on the map." : "");

  async function addActivity(session: MemberSession, tripId: string, s: ActivitySuggestion): Promise<{ note: string; activityId: string; created: boolean }> {
    const added = await session.addIdea(tripId, {
      cityCode: s.cityCode!,
      title: s.title,
      tags: s.tags,
      url: s.url,
      costCad: s.costCad,
      found: s.place ?? null,
      note: s.note ? `From the inbox: ${s.note}` : null,
    });
    if (added.existed) {
      // Already an idea: it still gets the links and pin the lookup found, where it has none.
      const filled = s.place ? " Added the links that were missing." : "";
      return { note: `${added.title} is already in ${added.cityName}'s ideas.${filled}${pinNote(added.pin)}`, activityId: added.activityId, created: false };
    }
    return { note: `Added to ${added.cityName}'s ideas.${pinNote(added.pin)}`, activityId: added.activityId, created: true };
  }

  /** A receipt becomes a shared expense: paid by whoever sent it (or accepts it), split equally between everyone on the ledger. */
  async function addExpense(session: MemberSession, tripId: string, s: ExpenseSuggestion): Promise<{ note: string; expenseId: string }> {
    if (!(s.currency in CURRENCIES)) throw new ApplyError(`Gadaboo doesn't know the currency ${s.currency}. Record it on the Expenses page.`);
    const { expenseId } = await session.addSharedExpense(tripId, {
      title: s.title,
      amount: s.amount,
      currency: s.currency,
      date: s.date ?? nowIso().slice(0, 10),
      category: s.category,
      notes: ["From the trip inbox.", s.note].filter(Boolean).join(" "),
    });
    return {
      expenseId,
      note: `Added to the expenses: ${formatMoney(s.amount, s.currency)} paid by ${session.member.name ?? "the sender"}, split between everyone. Change who paid or the split there.`,
    };
  }

  /** Adds an item's suggestion to the trip as `actor`. Failures are recorded on the item, not thrown. */
  async function apply(itemId: string, actor: { id: string; name: string | null }, override?: AcceptBody): Promise<InboxItem> {
    const item = await repos.inbox.get(itemId);
    if (!item) throw badRequest("That inbox item is gone");
    if (item.status === "applied") return item;
    let suggestion = item.suggestion;
    if (!suggestion) throw badRequest("There is nothing to add from this one");
    if (override?.cityCode && suggestion.kind === "activity") suggestion = { ...suggestion, cityCode: override.cityCode };

    let target: StopView | null = null;
    const record = (status: InboxItem["status"], note: string | null, extra: { appliedBy?: string | null; appliedAt?: string | null } = {}) =>
      repos.inbox.update(itemId, {
        status,
        note,
        stopId: target?.id ?? item.stopId,
        stopLabel: target ? stopLabel(target) : item.stopLabel,
        suggestion,
        ...extra,
      });

    try {
      const session = await ctx.members.as(actor);
      const view = suggestion.kind === "expense" ? null : await session.currentRoute(item.tripId);
      target = matchStop(view, suggestion, override);
      let note: string;
      if (suggestion.kind === "expense") {
        const added = await addExpense(session, item.tripId, suggestion);
        suggestion = { ...suggestion, expenseId: added.expenseId };
        note = added.note;
      } else if (suggestion.kind === "activity") {
        if (!suggestion.cityCode) throw new ApplyError("Pick the city this is in first.");
        const added = await addActivity(session, item.tripId, suggestion);
        suggestion = { ...suggestion, activityId: added.activityId, createdIdea: added.created };
        note = added.note;
      } else {
        if (!view || !target) throw new ApplyError("Pick a stop on the current route first.");
        if (suggestion.kind === "leg") {
          const added = await addLeg(session, target, suggestion);
          suggestion = { ...suggestion, legId: added.legId };
          note = added.note;
        } else {
          const added = await addStay(session, target, suggestion);
          suggestion = { ...suggestion, hotelId: added.hotelId, previousStatus: added.previousStatus };
          note = added.note;
        }
      }
      await record("applied", note, { appliedBy: actor.name ?? "Someone", appliedAt: nowIso() });
    } catch (e) {
      if (e instanceof MemberActionError && e.kind === "forbidden") await record("pending", "Waiting for an editor to accept it.");
      else if (e instanceof ApplyError || e instanceof AppError) await record("failed", e.message);
      else throw e;
    }
    ctx.notify(item.tripId, { kind: "inbox" }, actor.id);
    return (await repos.inbox.get(itemId))!;
  }

  /** Ideas and hotels get a place lookup; tickets and transport pages don't. */
  function needsLookup(s: InboxSuggestion): boolean {
    if (s.kind === "leg" || s.kind === "expense") return false;
    if (s.kind === "activity" && s.url && classifyLink(s.url) === "transport") return false;
    return true;
  }

  function lookupInput(s: ActivitySuggestion | StaySuggestion, rctx: ReaderContext, view: RouteView | null, previews: LinkPreview[], message: string): LookupInput {
    const byCode = new Map(rctx.cities.map((c) => [c.code, c]));
    const asCity = (code: string | null | undefined): LookupCity | null => {
      const c = code ? byCode.get(code) : undefined;
      return c ? { code: c.code, name: c.name, countryName: c.countryName } : null;
    };
    const routeCities = [...new Set(view?.stops.map((st) => st.city.code) ?? [])].map(asCity).filter((c): c is LookupCity => c !== null);
    const url = s.url;
    const preview = url ? previews.find((p) => p.url === url) : undefined;
    return {
      kind: s.kind,
      title: s.kind === "activity" ? s.title : [s.hotelName, s.areaName].filter(Boolean).join(", "),
      city: asCity(s.cityCode),
      routeCities,
      link: url ? { url, kind: classifyLink(url), title: preview?.title ?? null, author: preview?.author ?? null } : null,
      note: s.kind === "activity" ? s.note : null,
      message,
    };
  }

  /** The suggestion with what the lookup found; an idea without a city takes the lookup's. */
  function withPlace(s: InboxSuggestion, result: FindOutcome): InboxSuggestion {
    if (s.kind === "leg" || s.kind === "expense") return s;
    const cityCode = s.cityCode ?? result.cityCode;
    return { ...s, cityCode, place: result.place };
  }

  /**
   * Runs the lookups for one message side by side, within the per-message
   * budget. A lookup that errors or runs out of time is "failed" and keeps
   * whatever it had; a person can retry it from the inbox.
   */
  async function lookUp(
    entries: { suggestion: InboxSuggestion; input: LookupInput }[],
    messageUrls: string[],
    knownCities: Set<string>,
  ): Promise<Map<InboxSuggestion, { state: InboxLookupState; result: FindOutcome }>> {
    const out = new Map<InboxSuggestion, { state: InboxLookupState; result: FindOutcome }>();
    const model = ctx.lookupModel;
    if (!model || !entries.length) return out;
    // One deadline for the whole message: the model's requests and the geocoder after them.
    const results = await findPlacesWithin(
      Date.now() + LOOKUP_BUDGET_MS,
      { model, places: ctx.places, repos },
      entries.map(({ input }) => ({ input, messageUrls, knownCities })),
      (err) => ctx.log.warn({ err }, "inbox place lookup failed"),
    );
    entries.forEach(({ suggestion }, i) => {
      const result = results[i];
      out.set(suggestion, result ? { state: result.state, result } : { state: "failed", result: { state: "failed", place: null, cityCode: null } });
    });
    return out;
  }

  /** Reads one message and stores what it found; trusted editors' finds are added straight away. */
  /** Reads one message, with its Gemini calls (the reader and the lookups) counted as one read for the sender. */
  function receive(msg: Incoming): Promise<InboxItem[]> {
    return ctx.ai.run(msg.sender ? { id: msg.sender.id } : null, "read", () => receiveNow(msg));
  }

  async function receiveNow(msg: Incoming): Promise<InboxItem[]> {
    const text = (msg.text?.trim() || (msg.html ? htmlToText(msg.html) : "")).replace(/\r\n/g, "\n");
    const previews = (await previewLinks(findLinks(text), { fetch: options.linkPreviews })).map((p) =>
      p.title || !msg.linkTitles?.[p.url] ? p : { ...p, title: msg.linkTitles[p.url]! },
    );
    const view = await currentView(msg.tripId);
    const rctx = await readerContext(msg.tripId, view);
    const messageId = `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const base = {
      tripId: msg.tripId,
      messageId,
      source: msg.source,
      from: cut(msg.from, 200),
      fromName: cut(msg.fromName, 120),
      subject: cut(msg.subject, 200),
    };
    const firstLine = cut(text.split("\n").find((l) => l.trim()), 120);
    // The message itself, for everyone on the trip to read: emails, pastes and uploads, which members send to the
    // trip. Not chat messages (a Telegram group can include people who aren't on the trip, who never sent anything to
    // it), a photo for the agent or places read elsewhere.
    const kept = !msg.offer && !msg.found && (msg.source === "email" || msg.source === "paste" || msg.source === "upload");
    const keep = () =>
      !kept
        ? Promise.resolve()
        : repos.inbox.createMessage({
            ...base,
            id: messageId,
            text: text.slice(0, 60_000),
            attachments: [...(msg.pdfs ?? []), ...(msg.images ?? [])].map((f) => f.name.slice(0, 200)),
          });

    let found: ExtractedItem[];
    const already = msg.found ?? msg.read;
    if (already) found = already;
    else try {
      // Only Gemini costs anything. Over the allowance, a paste or upload gets the 429; an email or a Telegram
      // message (which can't be answered that way) becomes an item that says why it wasn't read.
      if (ctx.inboxReader.name === "gemini") await ctx.ai.charge(msg.sender ? { id: msg.sender.id } : null, "read");
      found = (await ctx.inboxReader.read({ from: msg.from, subject: msg.subject, text, links: previews, pdfs: msg.pdfs ?? [], images: msg.images ?? [] }, rctx)).items;
    } catch (e) {
      if (msg.offer) {
        if (!(e instanceof AiLimitError)) ctx.log.warn({ err: e }, "inbox reader failed on a photo for the agent");
        return [];
      }
      if (e instanceof AiLimitError && (msg.source === "paste" || msg.source === "upload")) throw e;
      if (!(e instanceof AiLimitError)) ctx.log.warn({ err: e }, "inbox reader failed");
      await keep();
      const id = await repos.inbox.create({
        ...base,
        kind: "unknown",
        status: "failed",
        summary: base.subject ?? firstLine ?? "Message",
        suggestion: null,
        stopId: null,
        stopLabel: null,
        note: `Couldn't read this: ${e instanceof Error ? e.message : "unknown error"}`,
      });
      ctx.notify(msg.tripId, { kind: "inbox" }, msg.sender?.id ?? "inbox");
      return [(await repos.inbox.get(id))!];
    }

    await keep();

    // What was found can name any city Gadaboo knows, not only the reader's list (the route's cities and the 200
    // biggest, which leaves out many now that the catalogue reaches past Asia).
    const listed = new Set(rctx.cities.map((c) => c.code));
    const named = found.flatMap((f) => [f.activity?.cityCode, f.stay?.cityCode, f.leg?.fromCityCode, f.leg?.toCityCode]);
    const missing = [...new Set(named.map((c) => c?.trim().toUpperCase() ?? "").filter((c) => /^[A-Z]{3}$/.test(c) && !listed.has(c)))];
    for (const c of (await repos.cities.getMany(missing)).values()) rctx.cities.push({ code: c.code, name: c.name, countryName: c.countryName });
    const known = new Set(rctx.cities.map((c) => c.code));
    const cityName = (code: string | null) => rctx.cities.find((c) => c.code === code)?.name ?? null;

    const truncated = text.length > MAX_BODY_CHARS ? " Only the first part of this long message was read." : "";
    const ids: string[] = [];
    const auto = !msg.offer && msg.trusted && msg.sender != null && hasRole(msg.sender.role, "editor");
    const noteFor = (waiting: string | null) => {
      const note = waiting ?? (auto || msg.offer ? null : msg.sender ? "Waiting for an editor to accept it." : `Sent by ${msg.from ?? "someone"}, who isn't on this trip.`);
      return note ? `${note}${truncated}` : truncated.trim() || null;
    };
    const created: Found[] = [];
    let lookups = 0;
    for (const ex of found) {
      const suggestion = toSuggestion(ex, known, previews);
      if (!suggestion) continue;
      if (msg.offer && suggestion.kind !== "leg" && suggestion.kind !== "stay") continue;
      const target = matchStop(view, suggestion);
      const held = msg.autoLimit !== undefined && created.length >= msg.autoLimit;
      const waiting = held
        ? LONG_LIST_NOTE
        : suggestion.kind === "expense" && msg.payerKnown === false
          ? "Sent in the group chat, so Gadaboo can't tell who paid. Whoever paid can accept it here, and it's recorded as theirs."
          : waitingNote(suggestion, target, cityName);
      const lookup = !held && ctx.lookupModel && needsLookup(suggestion) && lookups < (msg.maxLookups ?? MAX_LOOKUPS_PER_MESSAGE);
      if (lookup) lookups++;
      const id = await repos.inbox.create({
        ...base,
        kind: suggestion.kind,
        status: "pending",
        summary: cut(ex.summary, 200) ?? suggestion.kind,
        suggestion,
        stopId: target?.id ?? null,
        stopLabel: target ? stopLabel(target) : null,
        note: noteFor(waiting),
        lookup: lookup ? "pending" : "skipped",
      });
      ids.push(id);
      created.push({ id, suggestion, waiting, lookup: Boolean(lookup), held });
    }

    // Find the places behind the links before anything is added, so the activity
    // is created with its links and pin. Everyone watching sees "Finding the place…" meanwhile.
    if (lookups) {
      ctx.notify(msg.tripId, { kind: "inbox" }, msg.sender?.id ?? "inbox");
      const context = { message: [msg.subject, text].filter(Boolean).join("\n"), messageUrls: [...urlsIn(text), ...previews.map((p) => p.url)] };
      const outcomes = await lookUp(
        created.flatMap((c) =>
          c.lookup && c.suggestion.kind !== "leg" && c.suggestion.kind !== "expense"
            ? [{ suggestion: c.suggestion, input: lookupInput(c.suggestion, rctx, view, previews, context.message) }]
            : [],
        ),
        context.messageUrls,
        known,
      );
      for (const c of created) {
        const outcome = outcomes.get(c.suggestion);
        if (!outcome) continue;
        c.suggestion = withPlace(c.suggestion, outcome.result);
        const target = matchStop(view, c.suggestion);
        c.waiting = c.held ? LONG_LIST_NOTE : waitingNote(c.suggestion, target, cityName);
        await repos.inbox.update(c.id, {
          status: "pending",
          note: noteFor(c.waiting),
          stopId: target?.id ?? null,
          stopLabel: target ? stopLabel(target) : null,
          suggestion: c.suggestion,
          lookup: outcome.state,
        });
      }
    }
    if (auto) {
      for (const c of created) if (!c.waiting) await apply(c.id, { id: msg.sender!.id, name: msg.sender!.name });
    }
    if (!ids.length && msg.offer) return [];
    if (!ids.length) {
      ids.push(
        await repos.inbox.create({
          ...base,
          kind: "unknown",
          status: "pending",
          summary: base.subject ?? firstLine ?? "Message",
          suggestion: null,
          stopId: null,
          stopLabel: null,
          note:
            ctx.inboxReader.name === "gemini"
              ? `Nothing to add was found in this message.${truncated}`
              : "Gadaboo can only read links for now, and this message has none. Add it yourself in Activities, or discard it.",
        }),
      );
    }
    ctx.notify(msg.tripId, { kind: "inbox" }, msg.sender?.id ?? "inbox");
    return Promise.all(ids.map(async (id) => (await repos.inbox.get(id))!));
  }

  async function dismiss(itemId: string, by: string): Promise<InboxItem> {
    const item = await repos.inbox.get(itemId);
    if (!item) throw badRequest("That inbox item is gone");
    if (item.status !== "applied") {
      await repos.inbox.update(itemId, { status: "dismissed", note: item.note, stopId: item.stopId, stopLabel: item.stopLabel, suggestion: item.suggestion });
    }
    ctx.notify(item.tripId, { kind: "inbox" }, by);
    return (await repos.inbox.get(itemId))!;
  }

  /**
   * Runs the place lookup again for one item ("Couldn't find the place" → Try again).
   * An idea that was already added gets the links it is missing and, unless a
   * person placed it by hand, the new pin.
   */
  async function lookupAgain(itemId: string, actor: { id: string; name: string | null }): Promise<InboxItem> {
    const item = await repos.inbox.get(itemId);
    if (!item) throw badRequest("That inbox item is gone");
    if (!ctx.lookupModel) throw new AppError(503, "unavailable", "Finding places is turned off on this server");
    const suggestion = item.suggestion;
    if (!suggestion || suggestion.kind === "leg" || suggestion.kind === "expense") throw badRequest("There is no place to find for this one");
    const keep = { status: item.status, note: item.note, stopId: item.stopId, stopLabel: item.stopLabel, appliedBy: item.appliedBy, appliedAt: item.appliedAt };
    await repos.inbox.update(itemId, { ...keep, suggestion, lookup: "pending" });
    ctx.notify(item.tripId, { kind: "inbox" }, actor.id);

    const view = await currentView(item.tripId);
    const rctx = await readerContext(item.tripId, view);
    const message = [item.subject, item.summary].filter(Boolean).join("\n");
    const messageUrls = suggestion.url ? [suggestion.url] : [];
    const outcomes = await lookUp(
      [{ suggestion, input: lookupInput(suggestion, rctx, view, [], message) }],
      messageUrls,
      new Set(rctx.cities.map((c) => c.code)),
    );
    const outcome = outcomes.get(suggestion) ?? { state: "failed" as const, result: { state: "failed" as const, place: null, cityCode: null } };
    // A failed retry keeps what an earlier lookup found.
    const updated = outcome.state === "done" ? withPlace(suggestion, outcome.result) : suggestion;
    await repos.inbox.update(itemId, { ...keep, suggestion: updated, lookup: outcome.state });

    const place = updated.kind === "activity" ? updated.place : null;
    if (outcome.state === "done" && updated.kind === "activity" && updated.activityId && place && item.status === "applied") {
      try {
        await (await ctx.members.as(actor)).fillIdea(item.tripId, updated.activityId, place, updated.url);
      } catch (e) {
        // The item keeps what was found; the idea can still be filled in by hand.
        if (!(e instanceof MemberActionError)) throw e;
        ctx.log.warn({ err: e }, "couldn't update the activity after a lookup");
      }
    }
    ctx.notify(item.tripId, { kind: "inbox" }, actor.id);
    return (await repos.inbox.get(itemId))!;
  }

  /**
   * Takes an applied item off the trip again, as `actor` (an editor): the leg, the hotel on the stop (or back to how the
   * stop had it), the new idea or the expense. One that someone already removed by hand counts as undone.
   */
  async function undo(itemId: string, actor: { id: string; name: string | null }): Promise<InboxItem> {
    const item = await repos.inbox.get(itemId);
    if (!item) throw badRequest("That inbox item is gone");
    const s = item.suggestion;
    if (!canUndoInbox(item) || !s) throw badRequest("This one wasn't added by the inbox, so there is nothing to undo.");
    const session = await ctx.members.as(actor);
    try {
      if (s.kind === "leg") await session.removeLeg(item.stopId!, s.legId!, "latest");
      else if (s.kind === "stay") await session.removeStay(item.stopId!, s.hotelId!, "latest", s.previousStatus === "booked" ? null : s.previousStatus);
      else if (s.kind === "activity") await session.removeIdea(s.activityId!);
      else await session.removeExpense(s.expenseId!);
    } catch (e) {
      if (e instanceof MemberActionError && e.kind === "forbidden") throw new AppError(403, "forbidden", "Only an editor can undo this.");
      // Gone already (removed by hand, or the stop was): nothing left to take off.
      if (!(e instanceof MemberActionError && (e.kind === "not_found" || e.kind === "gone"))) throw e;
    }
    await repos.inbox.update(itemId, {
      status: "undone",
      note: `Taken off the trip by ${actor.name ?? "someone"}.`,
      stopId: item.stopId,
      stopLabel: item.stopLabel,
      suggestion: s,
      appliedBy: item.appliedBy,
      appliedAt: item.appliedAt,
    });
    ctx.notify(item.tripId, { kind: "inbox" }, actor.id);
    return (await repos.inbox.get(itemId))!;
  }
  /** What TikTok and YouTube say about links (titles and captions), when link previews are on; bare links otherwise. */
  const linkPreviews = (urls: string[]) => previewLinks(urls, { fetch: options.linkPreviews });

  return { receive, apply, dismiss, lookupAgain, undo, previewLinks: linkPreviews };
}

export type Inbox = ReturnType<typeof createInbox>;
