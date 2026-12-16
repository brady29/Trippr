import type { FunctionDeclaration } from "@google/genai";
import {
  ASSISTANT_MAX_PROPOSALS,
  LEG_MODES,
  PROPOSAL_STALE_MESSAGE,
  type AssistantChange,
  type AssistantProposal,
  type AssistantTurn,
  type FoundPlace,
  type Hub,
  type Leg,
  type LegMode,
  type LibraryActivity,
  type RouteView,
  type StopView,
} from "@gadaboo/contracts";
import {
  addDays,
  ARRIVE_MODES,
  bookingNames,
  buildItinerary,
  dayDate,
  daysBetween,
  describeNights as describeNightsRule,
  editImpact,
  listNames,
  planInsert,
  planNights,
  safeWebUrl,
  type ArriveMode,
  type RuleStop,
} from "@gadaboo/rules";
import { ruleHomeOfView, ruleStopsOfView } from "../route-view";
import { z } from "zod/v4";

/**
 * Changes to the plan (editors only), the pure part: the change_plan and
 * propose_changes tools' schema, checking each change against the route the
 * editor sees, the "always ask first" rules, the words on each card, and
 * status bookkeeping on stored turns. Nothing here writes; the changes are
 * made through the normal API as the editor (see changes.ts and
 * ../changesets).
 */

export const PROPOSE_TOOL_NAME = "propose_changes";
export const CHANGE_TOOL_NAME = "change_plan";
/** Viewers' tool, when trip chat is on: changes written up for an editor, posted in chat by the member. */
export const SUGGEST_TOOL_NAME = "suggest_to_editors";
/** Most changes change_plan takes in one call; more than ASSISTANT_MAX_PROPOSALS always asks first. */
export const MAX_CHANGES_PER_CALL = 10;

const id = z.string().min(1).max(80);
const code = z.string().regex(/^[A-Za-z]{3}$/, "City codes are three letters, like CKG");
const nights = z.number().int().min(0).max(120);
const moveBookings = z
  .boolean()
  .optional()
  .describe("Set true only when the member asked to change dates that a booked ticket or hotel depends on. Otherwise leave it out.");
const localDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/, "Use a local date-time with offset, like 2027-05-19T08:05+08:00");
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time like 09:30");
const end = z
  .object({
    hubId: id.optional().describe("A station id (like stn-xian-north) or an airport's IATA code, from a route's tickets"),
    cityCode: code.optional().describe("Or a city code: its main station, or its airport for flights"),
  })
  .describe("Give hubId or cityCode");

export const proposalSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("add_activity"),
      cityCode: code,
      title: z.string().trim().min(1).max(120),
      tags: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
      note: z.string().trim().max(280).optional().describe("Why it's worth doing; added as a comment"),
      url: z.string().trim().max(500).optional().describe("An https link about it, only if the member gave one or web search found it"),
    })
    .describe("A new activity idea in a city's shared library"),
  z
    .object({
      kind: z.literal("plan_activity"),
      stopId: id,
      activityId: id,
      day: z.number().int().min(1).max(120).optional().describe("1-based day within the stop"),
      startTime: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time like 09:30")
        .optional()
        .describe("Local start time, HH:MM"),
      durationMin: z.number().int().min(15).max(720).optional(),
    })
    .describe("Plan an existing activity idea at a stop in its city, optionally on a day and time (also moves one already planned)"),
  z
    .object({ kind: z.literal("set_nights"), stopId: id, nights, moveBookings })
    .describe("Change how many nights a stop has. Booked tickets and hotels keep their dates: a change that would move them comes back with a trade that keeps them."),
  z
    .object({
      kind: z.literal("add_stop"),
      cityCode: code,
      afterStopId: id.optional().describe("Insert after this stop; omitted means at the end"),
      nights,
      moveBookings,
    })
    .describe("Add a city to the route"),
  z
    .object({
      kind: z.literal("add_leg"),
      stopId: id.describe("The stop this travel arrives at"),
      mode: z.enum(LEG_MODES),
      from: end,
      to: end,
      operator: z.string().trim().max(80).optional(),
      number: z.string().trim().max(40).optional(),
      departAt: localDateTime.optional(),
      arriveAt: localDateTime.optional(),
      status: z.literal("idea").optional().describe("Always an idea; members book tickets themselves"),
    })
    .describe("A train, flight or other travel idea (not booked) for getting to a stop"),
  z.object({ kind: z.literal("remove_stop"), stopId: id }).describe("Remove a stop from the route, with its tickets and plans"),
  z
    .object({ kind: z.literal("reorder_stops"), stopIds: z.array(id).min(2).max(100).describe("Every stop id of the route, each once, in the new order") })
    .describe("Change the order of the stops"),
  z
    .object({
      kind: z.literal("move_nights"),
      fromStopId: id,
      toStopId: id,
      nights: z.number().int().min(1).max(60).optional().describe("How many nights to move; 1 by default"),
      moveBookings,
    })
    .describe("Take nights from one stop and give them to another; the trip length stays the same"),
  z
    .object({
      kind: z.literal("set_arrive_mode"),
      stopId: id,
      arriveMode: z.enum(ARRIVE_MODES as [ArriveMode, ...ArriveMode[]]),
      arriveNote: z.string().trim().max(200).optional().describe("A short travel note, like 'About 4.5 h by high-speed train'"),
    })
    .describe("Change how the group travels to a stop"),
  z
    .object({ kind: z.literal("unplan_activity"), stopId: id, activityId: id })
    .describe("Take a planned activity off a stop's plan; it stays in the city's ideas"),
  z
    .object({
      kind: z.literal("schedule_activity"),
      stopId: id,
      activityId: id,
      date: isoDay.optional().describe("The day, YYYY-MM-DD, within the stop's dates"),
      day: z.number().int().min(1).max(120).optional().describe("Or the 1-based day within the stop"),
      startTime: hhmm.optional().describe("Local start time, HH:MM"),
      durationMin: z.number().int().min(15).max(720).optional(),
    })
    .describe("Put an activity on a day of a stop in its city, optionally at a time (moves it if it is already planned)"),
  z
    .object({
      kind: z.literal("patch_leg"),
      legId: id,
      operator: z.string().trim().max(80).optional(),
      number: z.string().trim().max(40).optional(),
      departAt: localDateTime.optional(),
      arriveAt: localDateTime.optional(),
      priceCad: z.number().min(0).max(100_000).optional().describe("Per person, CAD"),
    })
    .describe("Change an unbooked ticket's details (booked tickets are changed by hand)"),
  z.object({ kind: z.literal("remove_leg"), legId: id }).describe("Remove an unbooked ticket or travel idea"),
  z
    .object({ kind: z.literal("choose_stay"), stopId: id, hotelId: id.describe("A hotel of this trip in the stop's city") })
    .describe("Choose the hotel for a stop; the others go back to the shortlist"),
  z
    .object({ kind: z.literal("add_note"), stopId: id, note: z.string().trim().min(1).max(500) })
    .describe("Add a line to a stop's notes"),
]);
export type ProposalInput = z.output<typeof proposalSchema>;
type LegEnd = z.output<typeof end>;

/** The schema the model sees; at runtime each suggestion is checked on its own (see parseProposeInput). */
export const proposeSchema = z.object({
  routeId: id.optional().describe("A route id from the snapshot. Defaults to the current route."),
  proposals: z.array(proposalSchema).min(1).max(ASSISTANT_MAX_PROPOSALS),
});

const KINDS_TEXT =
  "Kinds: add_activity (a new idea in a city's library), plan_activity (plan an existing idea at a stop, optionally on a day and time), " +
  "schedule_activity (put an activity on a date or day, optionally at a time), unplan_activity, set_nights, move_nights (take nights from one stop and give them to another), " +
  "add_stop, remove_stop, reorder_stops (every stop id in the new order), set_arrive_mode (how the group gets to a stop), add_note (a line in a stop's notes), " +
  "add_leg (a travel idea, never booked), patch_leg and remove_leg (unbooked tickets only), and choose_stay (pick a hotel of this trip for a stop).";

export const PROPOSE_DESCRIPTION = `Suggest up to ${ASSISTANT_MAX_PROPOSALS} changes to the trip. This changes nothing: each suggestion becomes a card with Apply and Dismiss buttons for the member, and Apply makes the change as them. ${KINDS_TEXT} Use ids from the snapshot or tool results. Invalid suggestions come back with the reason. Booked tickets and hotels fix their dates: a nights change or new stop that would move one comes back with a trade that keeps it, so suggest the trade unless the member asked to move the booking.`;

export const CHANGE_DESCRIPTION = `Change the trip's plan as the member, through the same checks as the app. Give every change for one request in one call (it is saved, and undone, as one change). Small changes are made straight away and the result says applied: true, with the route as it is now. Some changes always need the member's approval first: removing a stop, removing more than 3 nights, moving a booked ticket or hotel or a must-do, going past the latest return date, another route than the current one (unless the member named it), or more than ${ASSISTANT_MAX_PROPOSALS} changes at once. Those come back as cards with applied: false and the reason, and nothing changes until the member applies them. ${KINDS_TEXT} Use ids from the snapshot or tool results. Invalid changes come back with the reason. Booked tickets and hotels fix their dates: a nights change or new stop that would move one comes back with a trade that keeps it, so make the trade unless the member asked to move the booking.`;

const toolSchema = (schema: z.ZodType) => {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
};

export const SUGGEST_DESCRIPTION = `This member can't change the plan. When they want a change, write up to ${ASSISTANT_MAX_PROPOSALS} changes with this tool: it changes nothing, and each becomes a card the member can post in trip chat for an editor to apply (in trip chat itself, the cards are posted straight away). ${KINDS_TEXT} Use ids from the snapshot or tool results. Invalid changes come back with the reason.`;

export function suggestToolDefinition(): FunctionDeclaration {
  return { name: SUGGEST_TOOL_NAME, description: SUGGEST_DESCRIPTION, parametersJsonSchema: toolSchema(proposeSchema) };
}

export function proposeToolDefinition(): FunctionDeclaration {
  return { name: PROPOSE_TOOL_NAME, description: PROPOSE_DESCRIPTION, parametersJsonSchema: toolSchema(proposeSchema) };
}

/** The schema the model sees for change_plan; checked leniently at runtime (see parseChangeInput). */
export const changePlanSchema = z.object({
  routeId: id.optional().describe("A route id from the snapshot. Defaults to the current route."),
  changes: z.array(proposalSchema).min(1).max(MAX_CHANGES_PER_CALL),
});

export function changeToolDefinition(): FunctionDeclaration {
  return { name: CHANGE_TOOL_NAME, description: CHANGE_DESCRIPTION, parametersJsonSchema: toolSchema(changePlanSchema) };
}

export interface Dropped {
  /** 1-based position in the model's list. */
  n: number;
  kind: string | null;
  reason: string;
}

const issues = (error: z.ZodError) => error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ");

/**
 * Reads the tool input leniently: each suggestion is validated on its own, so
 * one bad one doesn't sink the rest. Only a missing list is an error.
 * `room` is how many more suggestions this answer may still make.
 */
export function parseProposeInput(
  input: unknown,
  room: number = ASSISTANT_MAX_PROPOSALS,
  tool: { name: string; list: "proposals" | "changes"; limit: string } = {
    name: PROPOSE_TOOL_NAME,
    list: "proposals",
    limit: `That's the limit of ${ASSISTANT_MAX_PROPOSALS} suggestions per answer.`,
  },
): { routeId?: string; items: { n: number; proposal: ProposalInput }[]; dropped: Dropped[] } | { error: string } {
  const outer = z.object({ routeId: id.optional(), [tool.list]: z.array(z.unknown()).min(1) }).safeParse(input ?? {});
  if (!outer.success) return { error: `Invalid input for ${tool.name}: ${issues(outer.error)}` };
  const list = (outer.data as Record<string, unknown>)[tool.list] as unknown[];
  const items: { n: number; proposal: ProposalInput }[] = [];
  const dropped: Dropped[] = [];
  list.forEach((raw, i) => {
    const n = i + 1;
    const kind = raw && typeof raw === "object" && typeof (raw as { kind?: unknown }).kind === "string" ? String((raw as { kind: string }).kind).slice(0, 40) : null;
    if (items.length >= room) {
      dropped.push({ n, kind, reason: tool.limit });
      return;
    }
    const parsed = proposalSchema.safeParse(raw);
    if (parsed.success) items.push({ n, proposal: parsed.data });
    else dropped.push({ n, kind, reason: issues(parsed.error) });
  });
  return { routeId: outer.data.routeId as string | undefined, items, dropped };
}

/** change_plan's input: the same list of changes, under `changes`, up to MAX_CHANGES_PER_CALL. */
export const parseChangeInput = (input: unknown) =>
  parseProposeInput(input, MAX_CHANGES_PER_CALL, {
    name: CHANGE_TOOL_NAME,
    list: "changes",
    limit: `That's the limit of ${MAX_CHANGES_PER_CALL} changes in one call.`,
  });

// --- checking against the trip -------------------------------------------------

/** What a suggestion is checked against: the route and library as the editor sees them. */
export interface ProposalFacts {
  view: RouteView;
  activities: (Pick<LibraryActivity, "id" | "title" | "cityCode" | "cityName"> & { tags?: string[] })[];
  /** Known cities by code (upper case). */
  cities: Map<string, { code: string; name: string }>;
  /** Hubs found for leg ends, by hubKey. */
  hubs: Map<string, Hub>;
  /** The trip's hotels by id, for choose_stay. */
  hotels?: Map<string, { id: string; name: string; cityCode: string; cityName?: string }>;
}

export const hubKind = (mode: LegMode) => (mode === "flight" ? "airport" : "station");
/** How a leg end is looked up: a hub by id, or a city's main station or airport. */
export const hubKey = (side: LegEnd, mode: LegMode) =>
  side.hubId ? `hub:${side.hubId}` : `city:${(side.cityCode ?? "").toUpperCase()}:${hubKind(mode)}`;

export interface CheckedProposal {
  kind: AssistantChange["kind"];
  change: AssistantChange;
  summary: string;
  routeId: string | null;
  version: number | null;
  /** Set when this change on its own needs the member's approval first: why, in one sentence. */
  risk?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const TAG = /^[a-z0-9][a-z0-9 -]*$/;

export const MODE_LABEL: Record<LegMode, string> = {
  flight: "flight",
  hsr: "high-speed train",
  train: "train",
  road: "road trip",
  boat: "boat",
  maglev: "maglev",
};

/** "Tue May 12 08:05" from a local date-time with offset. */
const when = (dateTime: string) => `${dayDate(dateTime.slice(0, 10))} ${dateTime.slice(11, 16)}`;

/** The words on a card for planning an activity: "Plan Shibuya Sky on Day 3 (Tue May 11) at 18:30 for 90 min". */
export function describePlan(p: {
  title: string;
  cityName: string;
  moving: boolean;
  dayIndex: number | null;
  date: string | null;
  stopDay?: number;
  startTime?: string;
  durationMin?: number;
}): string {
  const verb = p.moving ? "Move" : "Plan";
  let on: string;
  if (p.stopDay && p.dayIndex != null && p.date) on = ` on Day ${p.dayIndex} (${dayDate(p.date)})`;
  else if (p.stopDay) on = ` on day ${p.stopDay} in ${p.cityName}`;
  else on = ` in ${p.cityName}`;
  const at = p.startTime ? ` at ${p.startTime}` : "";
  const length = p.durationMin ? ` for ${p.durationMin} min` : "";
  return `${verb} ${p.title}${on}${at}${length}`;
}

/** "Tokyo: 4 → 5 nights" */
export const describeNights = (cityName: string, from: number, to: number) => `${cityName}: ${from} → ${plural(to, "night")}`;

export const describeAddStop = (cityName: string, nights: number, afterCity: string | null) =>
  `Add ${cityName} for ${plural(nights, "night")} ${afterCity ? `after ${afterCity}` : "at the end of the route"}`;

export const describeAddActivity = (title: string, cityName: string) => `Add "${title}" to ${cityName}'s ideas`;

export function describeLeg(p: { mode: LegMode; cityName: string; from: string; to: string; number: string | null; departAt: string | null }) {
  const details = [p.number, p.departAt ? when(p.departAt) : null].filter(Boolean).join(", ");
  return `Add a ${MODE_LABEL[p.mode]} idea to ${p.cityName}: ${p.from} → ${p.to}${details ? ` (${details})` : ""}`;
}

/** What the place lookup found, as a second line on the card; null when it found nothing worth showing. */
export function describePlace(place: FoundPlace | null | undefined): string | null {
  if (!place) return null;
  const links = [place.website && "website", place.ticketUrl && "tickets", place.reserveUrl && "reservations", place.eventDate && `date ${dayDate(place.eventDate)}`].filter(
    (x): x is string => Boolean(x),
  );
  const pin =
    place.placeStatus === "placed" ? "pin on the map" : place.placeStatus === "check" ? "a pin to check" : place.placeStatus === "not_found" ? "not found on the map" : null;
  const parts = [links.length ? `Found ${links.join(", ")}` : null, pin ? (links.length ? pin : `${pin[0]!.toUpperCase()}${pin.slice(1)}`) : null].filter(Boolean);
  return parts.length ? `${parts.join("; ")}.` : null;
}

export const describeRemoveStop = (cityName: string, nights: number) => `Remove ${cityName} (${plural(nights, "night")}) from the route`;

export const describeMoveNights = (n: number, from: string, to: string) => `Move ${plural(n, "night")} from ${from} to ${to}`;

export const describeArriveMode = (cityName: string, from: ArriveMode, to: ArriveMode) =>
  from === to ? `Change the travel note for ${cityName}` : `Change how you get to ${cityName}: ${MODE_LABEL[from]} → ${MODE_LABEL[to]}`;

export const describeUnplan = (title: string, cityName: string) => `Take ${title} off the ${cityName} plan`;

export const describeChooseStay = (hotel: string, cityName: string) => `Choose ${hotel} for ${cityName}`;

export const describeNote = (cityName: string, note: string) => `Add a note to ${cityName}: "${note.length > 80 ? `${note.slice(0, 79)}…` : note}"`;

/** "flight CA123" or "train Beijing West → Xi'an North". */
export function legName(leg: Pick<Leg, "mode" | "number" | "from" | "to">): string {
  return leg.number ? `the ${MODE_LABEL[leg.mode]} ${leg.number}` : `the ${MODE_LABEL[leg.mode]} ${leg.from.name} → ${leg.to.name}`;
}

export function describeLegPatch(
  leg: Pick<Leg, "mode" | "number" | "from" | "to">,
  cityName: string | null,
  patch: { operator?: string | null; number?: string | null; departAt?: string | null; arriveAt?: string | null; priceCad?: number | null },
): string {
  const parts = [
    patch.departAt ? `leaves ${when(patch.departAt)}` : null,
    patch.arriveAt ? `arrives ${when(patch.arriveAt)}` : null,
    patch.number ? `number ${patch.number}` : null,
    patch.operator ? `with ${patch.operator}` : null,
    patch.priceCad != null ? `$${Math.round(patch.priceCad)} per person` : null,
  ].filter(Boolean);
  return `Change ${legName(leg)}${cityName ? ` to ${cityName}` : " home"}: ${parts.join(", ")}`;
}

export const describeRemoveLeg = (leg: Pick<Leg, "mode" | "number" | "from" | "to">, cityName: string | null) =>
  `Remove ${legName(leg)}${cityName ? ` to ${cityName}` : " home"}`;

/**
 * "Move Seoul before Busan" when one stop moved; otherwise the new order. `before` is the route's stops in their
 * order now; `after` is every stop id in the new order.
 */
export function describeReorder(before: { id: string; cityName: string }[], after: string[]): string {
  const name = new Map(before.map((s) => [s.id, s.cityName]));
  const ids = before.map((s) => s.id);
  const without = (list: string[], x: string) => list.filter((y) => y !== x);
  const moved = ids.find((x) => without(ids, x).join() === without(after, x).join());
  if (moved) {
    const at = after.indexOf(moved);
    const next = after[at + 1];
    return next ? `Move ${name.get(moved)} before ${name.get(next)}` : `Move ${name.get(moved)} to the end, after ${name.get(after[at - 1]!)}`;
  }
  const cities = after.map((x) => name.get(x) ?? x);
  return `Reorder the stops: ${cities.slice(0, 6).join(", ")}${cities.length > 6 ? ", …" : ""}`;
}

/** Applied changes read in the past tense: "Add Osaka…" becomes "Added Osaka…". */
const PAST: Record<string, string> = { Add: "Added", Plan: "Planned", Move: "Moved", Remove: "Removed", Change: "Changed", Take: "Took", Choose: "Chose", Reorder: "Reordered" };
export function pastTense(summary: string): string {
  const [first, ...rest] = summary.split(" ");
  const past = first ? PAST[first] : undefined;
  return past ? [past, ...rest].join(" ") : summary;
}

/** A stop's notes hold at most this many characters (the API's limit). */
export const NOTES_MAX = 2000;
/** The stop's notes with one more line. */
export const joinNote = (notes: string | null | undefined, note: string) => (notes?.trim() ? `${notes.trimEnd()}\n${note}` : note);

export const MUST_DO_TAG = "must-do";
const isMustDo = (facts: ProposalFacts, activityId: string) => facts.activities.find((a) => a.id === activityId)?.tags?.includes(MUST_DO_TAG) ?? false;

/** A ticket on the route: on the way to a stop, or home (stop null). */
export function findLeg(view: RouteView, legId: string): { leg: Leg; stop: StopView | null } | null {
  for (const stop of view.stops) {
    const leg = stop.legs.find((l) => l.id === legId);
    if (leg) return { leg, stop };
  }
  const home = (view.homeLegs ?? []).find((l) => l.id === legId);
  return home ? { leg: home, stop: null } : null;
}

const movesBookings = (moved: string[]) => `It moves ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates.`;

const withNightsRules = (rules: RuleStop[], changes: { stopId: string; nights: number }[]) =>
  rules.map((r) => {
    const c = changes.find((x) => x.stopId === r.id);
    return c ? { ...r, nights: c.nights } : r;
  });

/** The stops in the order given; stops the order doesn't name (new ones) keep their place after the one before. */
function reorderRules(rules: RuleStop[], order: string[]): RuleStop[] {
  const byId = new Map(rules.map((r) => [r.id, r]));
  const named = order.flatMap((x) => (byId.has(x) ? [byId.get(x)!] : []));
  const rest = rules.filter((r) => !order.includes(r.id));
  return [...named, ...rest];
}

/** Bookings whose dates the edited stops no longer keep. */
function movedBookings(view: RouteView, after: RuleStop[]): string[] {
  return bookingNames(editImpact(view.trip.startDate, ruleStopsOfView(view), after, ruleHomeOfView(view)).breaks);
}

/** The route's stops (as the date rules see them) after a list of checked changes, in order. */
export function simulateStops(view: RouteView, changes: AssistantChange[], cityName: (code: string) => string = (c) => c): RuleStop[] {
  let stops = ruleStopsOfView(view);
  changes.forEach((c, i) => {
    switch (c.kind) {
      case "set_nights":
        stops = withNightsRules(stops, [{ stopId: c.stopId, nights: c.nights }]);
        break;
      case "move_nights": {
        const from = stops.find((s) => s.id === c.fromStopId);
        const to = stops.find((s) => s.id === c.toStopId);
        if (from && to) stops = withNightsRules(stops, [{ stopId: from.id, nights: Math.max(from.nights - c.nights, 0) }, { stopId: to.id, nights: to.nights + c.nights }]);
        break;
      }
      case "add_stop": {
        const at = c.afterStopId ? stops.findIndex((s) => s.id === c.afterStopId) + 1 : stops.length;
        const added: RuleStop = { id: `new-${i}`, nights: c.nights, cityName: cityName(c.cityCode), countryIso: "", countryName: "", visaRule: null };
        stops = [...stops.slice(0, at), added, ...stops.slice(at)];
        break;
      }
      case "remove_stop":
        stops = stops.filter((s) => s.id !== c.stopId);
        break;
      case "reorder_stops":
        stops = reorderRules(stops, c.stopIds);
        break;
      default:
        break;
    }
  });
  return stops;
}

/** A direct change with more than this many changes always asks first. */
export const DIRECT_MAX_CHANGES = ASSISTANT_MAX_PROPOSALS;
/** Removing more nights than this in total always asks first. */
export const DIRECT_MAX_NIGHTS_REMOVED = 3;

const mentions = (question: string, name: string) => name.trim().length > 0 && question.toLowerCase().includes(name.trim().toLowerCase());

/**
 * The "always ask first" rules: why a set of checked changes must come back
 * as cards for the member to approve, even for an editor, or null when the
 * agent may make them straight away. The set counts as one: a stop removed,
 * more than 3 nights removed in total, a booked ticket or hotel or a must-do
 * moved or broken, the trip home after its latest return date, a route other
 * than the current one that the member didn't name, more than 5 changes.
 */
export function askFirstReason(
  checked: Pick<CheckedProposal, "change" | "risk">[],
  facts: Pick<ProposalFacts, "view" | "cities">,
  context: { currentRouteId: string | null; question: string },
): string | null {
  const { view } = facts;
  if (checked.length > DIRECT_MAX_CHANGES) return `That's ${checked.length} changes at once.`;
  const risky = checked.find((c) => c.risk);
  if (risky) return risky.risk!;
  const touchesRoute = checked.some((c) => c.change.kind !== "add_activity");
  if (touchesRoute && context.currentRouteId && view.route.id !== context.currentRouteId && !mentions(context.question, view.route.name) && !context.question.includes(view.route.id)) {
    return `It changes the route "${view.route.name}", not the current one.`;
  }
  const changes = checked.map((c) => c.change);
  const after = simulateStops(view, changes, (code) => facts.cities.get(code.toUpperCase())?.name ?? code);
  const nightsBefore = new Map(view.stops.map((s) => [s.id, s.nights]));
  const removed = after.reduce((sum, s) => sum + Math.max((nightsBefore.get(s.id) ?? s.nights) - s.nights, 0), 0);
  if (removed > DIRECT_MAX_NIGHTS_REMOVED) return `It removes ${plural(removed, "night")}.`;
  const impact = editImpact(view.trip.startDate, ruleStopsOfView(view), after, ruleHomeOfView(view));
  const moved = bookingNames(impact.breaks);
  if (moved.length) return movesBookings(moved);
  const latest = view.trip.latestReturn;
  if (latest && impact.homeAfter > latest && impact.homeAfter > impact.homeBefore) {
    return `It gets you home on ${dayDate(impact.homeAfter)}, after the latest return date (${dayDate(latest)}).`;
  }
  return null;
}

/**
 * Checks one suggestion against the route and library the editor sees.
 * Returns the exact change Apply will send and the words on the card, or the
 * reason it was dropped (which the model reads).
 */
export function checkProposal(p: ProposalInput, facts: ProposalFacts): CheckedProposal | { reason: string } {
  const { view } = facts;
  const routeBound = { routeId: view.route.id, version: view.route.version };
  const stopOf = (stopId: string) => view.stops.find((s) => s.id === stopId);
  const noStop = (stopId: string) => ({ reason: `There is no stop ${stopId} on the route "${view.route.name}" (${view.route.id}).` });
  const city = (cityCode: string) => facts.cities.get(cityCode.toUpperCase());

  switch (p.kind) {
    case "add_activity": {
      const c = city(p.cityCode);
      if (!c) return { reason: `There is no city ${p.cityCode.toUpperCase()}.` };
      const title = p.title.trim();
      const dup = facts.activities.find((a) => a.cityCode === c.code && norm(a.title) === norm(title));
      if (dup) return { reason: `"${dup.title}" is already an idea in ${c.name} (activity id ${dup.id}). Suggest plan_activity to plan it instead.` };
      let url: string | null = null;
      if (p.url) {
        url = safeWebUrl(p.url);
        if (!url) return { reason: "url must be a public https link." };
      }
      const tags = [...new Set((p.tags ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t.length <= 24 && TAG.test(t)))];
      return {
        kind: p.kind,
        change: { kind: "add_activity", cityCode: c.code, title, tags, note: p.note?.trim() || null, url },
        summary: describeAddActivity(title, c.name),
        // A new idea goes in the city's library, not on a route, so route changes don't affect it.
        routeId: null,
        version: null,
      };
    }

    case "plan_activity": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      const activity = facts.activities.find((a) => a.id === p.activityId);
      if (!activity) return { reason: `There is no activity ${p.activityId} in this trip.` };
      if (activity.cityCode !== stop.city.code) {
        return { reason: `${activity.title} is in ${activity.cityName}, but stop ${stop.id} is ${stop.city.name}. Plan it at a stop in ${activity.cityName}.` };
      }
      const days = Math.max(stop.nights, 1);
      if (p.day && p.day > days) return { reason: `${stop.city.name} has ${plural(days, "day")} on this route; day must be 1 to ${days}.` };
      const current = stop.planned.find((a) => a.id === activity.id);
      const same =
        current &&
        (p.day === undefined || p.day === current.day) &&
        (p.startTime === undefined || p.startTime === current.startTime) &&
        (p.durationMin === undefined || p.durationMin === current.durationMin);
      if (same) return { reason: `${activity.title} is already planned in ${stop.city.name}${current.day ? ` on day ${current.day}` : ""}${current.startTime ? ` at ${current.startTime}` : ""}.` };
      const date = p.day ? addDays(stop.arrive, p.day - 1) : null;
      const dayIndex = date ? (buildItinerary(view.stops).days.find((d) => d.date === date)?.index ?? null) : null;
      return {
        kind: p.kind,
        change: {
          kind: "plan_activity",
          stopId: stop.id,
          activityId: activity.id,
          ...(p.day !== undefined ? { day: p.day } : {}),
          ...(p.startTime !== undefined ? { startTime: p.startTime } : {}),
          ...(p.durationMin !== undefined ? { durationMin: p.durationMin } : {}),
        },
        summary: describePlan({
          title: activity.title,
          cityName: stop.city.name,
          moving: Boolean(current),
          dayIndex,
          date,
          stopDay: p.day,
          startTime: p.startTime,
          durationMin: p.durationMin,
        }),
        ...routeBound,
        ...(current?.day && p.day !== undefined && p.day !== current.day && isMustDo(facts, activity.id) ? { risk: `${activity.title} is a must-do.` } : {}),
      };
    }

    case "set_nights": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      if (stop.nights === p.nights) return { reason: `${stop.city.name} already has ${plural(p.nights, "night")}.` };
      // Booked tickets and hotels fix their dates: protect them unless the member asked to move them.
      const rules = ruleStopsOfView(view);
      const home = ruleHomeOfView(view);
      const plan = planNights(view.trip.startDate, rules, stop.id, p.nights - stop.nights, home);
      const moved = bookingNames(plan.shift.impact.breaks);
      if (moved.length && !p.moveBookings) {
        const trade = plan.trades[0];
        const other = trade && view.stops.find((s) => s.id === trade.withStopId);
        return {
          reason:
            `That would move ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates. ` +
            (trade && other
              ? `To keep every booking, suggest it together with set_nights for ${other.city.name} (${other.id}) to ${trade.changes.find((c) => c.stopId === other.id)!.nights} (${describeNightsRule(rules, trade.changes)}). `
              : "No trade with another stop keeps every booking. ") +
            "Only suggest moving the booking if the member asked for that, and then set moveBookings: true.",
        };
      }
      return {
        kind: p.kind,
        change: { kind: "set_nights", stopId: stop.id, nights: p.nights },
        summary: describeNights(stop.city.name, stop.nights, p.nights) + (moved.length ? ` (moves ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates)` : ""),
        ...routeBound,
        ...(moved.length ? { risk: movesBookings(moved) } : {}),
      };
    }

    case "add_stop": {
      const c = city(p.cityCode);
      if (!c) return { reason: `There is no city ${p.cityCode.toUpperCase()}.` };
      const after = p.afterStopId ? stopOf(p.afterStopId) : null;
      if (p.afterStopId && !after) return noStop(p.afterStopId);
      const rules = ruleStopsOfView(view);
      const position = after ? view.stops.indexOf(after) + 1 : view.stops.length;
      const plan = planInsert(
        view.trip.startDate,
        rules,
        // Anchors only need the dates; the country matters for visa checks, which this doesn't run.
        { id: "new", nights: p.nights, cityName: c.name, countryIso: "", countryName: "", visaRule: null },
        position,
        ruleHomeOfView(view),
      );
      const moved = bookingNames(plan.impact.breaks);
      if (moved.length && !p.moveBookings) {
        const trade = plan.trades[0];
        const other = trade && view.stops.find((s) => s.id === trade.withStopId);
        return {
          reason:
            `Adding ${plural(p.nights, "night")} in ${c.name} there would move ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates. ` +
            (trade && other
              ? `To keep every booking, also suggest set_nights for ${other.city.name} (${other.id}) to ${other.nights - p.nights}. `
              : "No single stop can give up the nights without moving a booking. ") +
            "Only suggest moving the booking if the member asked for that, and then set moveBookings: true.",
        };
      }
      return {
        kind: p.kind,
        change: { kind: "add_stop", cityCode: c.code, afterStopId: after?.id ?? null, nights: p.nights },
        summary: describeAddStop(c.name, p.nights, after ? after.city.name : null) + (moved.length ? ` (moves ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates)` : ""),
        ...routeBound,
        ...(moved.length ? { risk: movesBookings(moved) } : {}),
      };
    }

    case "add_leg": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      const hubs: Hub[] = [];
      for (const [side, value] of [
        ["from", p.from],
        ["to", p.to],
      ] as const) {
        if (Boolean(value.hubId) === Boolean(value.cityCode)) return { reason: `${side} needs exactly one of hubId or cityCode.` };
        const hub = facts.hubs.get(hubKey(value, p.mode));
        if (!hub) {
          return {
            reason: value.hubId
              ? `There is no station or airport ${value.hubId}.`
              : `No ${hubKind(p.mode)} is known in ${value.cityCode!.toUpperCase()}; give a hubId instead.`,
          };
        }
        if (p.mode === "flight" ? hub.kind !== "airport" : hub.kind !== "station") {
          return { reason: `${hub.name} is ${hub.kind === "airport" ? "an airport" : "a station"}; a ${MODE_LABEL[p.mode]} needs ${p.mode === "flight" ? "airports" : "stations"}.` };
        }
        hubs.push(hub);
      }
      const [from, to] = hubs as [Hub, Hub];
      if (from.id === to.id) return { reason: "from and to are the same place." };
      const number = p.number?.trim() || null;
      const day = p.departAt?.slice(0, 10);
      if (number && stop.legs.some((l) => l.number === number && (!day || (l.departAt ?? "").startsWith(day)))) {
        return { reason: `${number} is already on the way to ${stop.city.name}.` };
      }
      return {
        kind: p.kind,
        change: {
          kind: "add_leg",
          stopId: stop.id,
          mode: p.mode,
          from: { kind: from.kind, id: from.id },
          to: { kind: to.kind, id: to.id },
          operator: p.operator?.trim() || null,
          number,
          departAt: p.departAt ?? null,
          arriveAt: p.arriveAt ?? null,
          status: "idea",
        },
        summary: describeLeg({ mode: p.mode, cityName: stop.city.name, from: from.name, to: to.name, number, departAt: p.departAt ?? null }),
        ...routeBound,
      };
    }

    case "remove_stop": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      if (view.stops.length === 1) return { reason: `${stop.city.name} is the only stop on the route.` };
      return {
        kind: p.kind,
        change: { kind: "remove_stop", stopId: stop.id },
        summary: describeRemoveStop(stop.city.name, stop.nights),
        ...routeBound,
        risk: "It removes a stop.",
      };
    }

    case "reorder_stops": {
      const current = view.stops.map((s) => s.id);
      const given = new Set(p.stopIds);
      if (given.size !== p.stopIds.length || given.size !== current.length || !current.every((sid) => given.has(sid))) {
        return { reason: `stopIds must list every stop of the route exactly once, in the new order: ${current.join(", ")}.` };
      }
      if (p.stopIds.every((sid, i) => sid === current[i])) return { reason: "The stops are already in that order." };
      const moved = movedBookings(view, reorderRules(ruleStopsOfView(view), p.stopIds));
      const names = view.stops.map((s) => ({ id: s.id, cityName: s.city.name }));
      return {
        kind: p.kind,
        change: { kind: "reorder_stops", stopIds: [...p.stopIds] },
        summary: describeReorder(names, p.stopIds) + (moved.length ? ` (moves ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates)` : ""),
        ...routeBound,
        ...(moved.length ? { risk: movesBookings(moved) } : {}),
      };
    }

    case "move_nights": {
      const from = stopOf(p.fromStopId);
      if (!from) return noStop(p.fromStopId);
      const to = stopOf(p.toStopId);
      if (!to) return noStop(p.toStopId);
      if (from.id === to.id) return { reason: "fromStopId and toStopId are the same stop." };
      const n = p.nights ?? 1;
      if (from.nights < n) return { reason: `${from.city.name} has only ${plural(from.nights, "night")}.` };
      const changes = [
        { stopId: from.id, nights: from.nights - n },
        { stopId: to.id, nights: to.nights + n },
      ];
      const moved = movedBookings(view, withNightsRules(ruleStopsOfView(view), changes));
      if (moved.length && !p.moveBookings) {
        return {
          reason:
            `That would move ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates. ` +
            "Only move the booking if the member asked for that, and then set moveBookings: true.",
        };
      }
      return {
        kind: p.kind,
        change: { kind: "move_nights", fromStopId: from.id, toStopId: to.id, nights: n },
        summary: describeMoveNights(n, from.city.name, to.city.name) + (moved.length ? ` (moves ${listNames(moved)} off ${moved.length === 1 ? "its" : "their"} booked dates)` : ""),
        ...routeBound,
        ...(moved.length ? { risk: movesBookings(moved) } : {}),
      };
    }

    case "set_arrive_mode": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      const note = p.arriveNote?.trim() || undefined;
      if (stop.arriveMode === p.arriveMode && (note === undefined || note === (stop.arriveNote ?? ""))) {
        return { reason: `The group already gets to ${stop.city.name} by ${MODE_LABEL[p.arriveMode]}.` };
      }
      return {
        kind: p.kind,
        change: { kind: "set_arrive_mode", stopId: stop.id, arriveMode: p.arriveMode, ...(note !== undefined ? { arriveNote: note } : {}) },
        summary: describeArriveMode(stop.city.name, stop.arriveMode, p.arriveMode),
        ...routeBound,
      };
    }

    case "unplan_activity": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      const planned = stop.planned.find((a) => a.id === p.activityId);
      if (!planned) return { reason: `Activity ${p.activityId} isn't planned in ${stop.city.name} on this route.` };
      return {
        kind: p.kind,
        change: { kind: "unplan_activity", stopId: stop.id, activityId: planned.id },
        summary: describeUnplan(planned.title, stop.city.name),
        ...routeBound,
        ...(isMustDo(facts, planned.id) ? { risk: `${planned.title} is a must-do.` } : {}),
      };
    }

    case "schedule_activity": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      const activity = facts.activities.find((a) => a.id === p.activityId);
      if (!activity) return { reason: `There is no activity ${p.activityId} in this trip.` };
      if (activity.cityCode !== stop.city.code) {
        return { reason: `${activity.title} is in ${activity.cityName}, but stop ${stop.id} is ${stop.city.name}. Plan it at a stop in ${activity.cityName}.` };
      }
      const days = Math.max(stop.nights, 1);
      let day = p.day;
      if (p.date) {
        day = daysBetween(stop.arrive, p.date) + 1;
        if (day < 1 || day > days) {
          return { reason: `${p.date} isn't during the ${stop.city.name} stop (${dayDate(stop.arrive)} to ${dayDate(addDays(stop.arrive, days - 1))}).` };
        }
      }
      if (!day) return { reason: "Give a date or a day for schedule_activity." };
      if (day > days) return { reason: `${stop.city.name} has ${plural(days, "day")} on this route; day must be 1 to ${days}.` };
      const current = stop.planned.find((a) => a.id === activity.id);
      const same =
        current && day === current.day && (p.startTime === undefined || p.startTime === current.startTime) && (p.durationMin === undefined || p.durationMin === current.durationMin);
      if (same) return { reason: `${activity.title} is already planned in ${stop.city.name} on day ${day}${current.startTime ? ` at ${current.startTime}` : ""}.` };
      const date = addDays(stop.arrive, day - 1);
      const dayIndex = buildItinerary(view.stops).days.find((d) => d.date === date)?.index ?? null;
      return {
        kind: p.kind,
        change: {
          kind: "schedule_activity",
          stopId: stop.id,
          activityId: activity.id,
          day,
          ...(p.startTime !== undefined ? { startTime: p.startTime } : {}),
          ...(p.durationMin !== undefined ? { durationMin: p.durationMin } : {}),
        },
        summary: describePlan({ title: activity.title, cityName: stop.city.name, moving: Boolean(current), dayIndex, date, stopDay: day, startTime: p.startTime, durationMin: p.durationMin }),
        ...routeBound,
        ...(current?.day && current.day !== day && isMustDo(facts, activity.id) ? { risk: `${activity.title} is a must-do.` } : {}),
      };
    }

    case "patch_leg": {
      const found = findLeg(view, p.legId);
      if (!found) return { reason: `There is no ticket ${p.legId} on the route "${view.route.name}".` };
      const { leg, stop } = found;
      if (leg.status === "booked") return { reason: `${legName(leg)} is booked. Booked tickets are changed by hand, with the provider.` };
      const patch: { operator?: string; number?: string; departAt?: string; arriveAt?: string; priceCad?: number } = {};
      if (p.operator !== undefined && p.operator !== (leg.operator ?? "")) patch.operator = p.operator;
      if (p.number !== undefined && p.number !== (leg.number ?? "")) patch.number = p.number;
      if (p.departAt !== undefined && p.departAt !== leg.departAt) patch.departAt = p.departAt;
      if (p.arriveAt !== undefined && p.arriveAt !== leg.arriveAt) patch.arriveAt = p.arriveAt;
      if (p.priceCad !== undefined && p.priceCad !== leg.priceCad) patch.priceCad = p.priceCad;
      if (!Object.keys(patch).length) return { reason: `Nothing to change on ${legName(leg)}: give the new operator, number, times or price.` };
      return {
        kind: p.kind,
        change: { kind: "patch_leg", legId: leg.id, patch },
        summary: describeLegPatch(leg, stop?.city.name ?? null, patch),
        ...routeBound,
        ...(leg.status === "held" ? { risk: `It changes ${legName(leg)}, which is held.` } : {}),
      };
    }

    case "remove_leg": {
      const found = findLeg(view, p.legId);
      if (!found) return { reason: `There is no ticket ${p.legId} on the route "${view.route.name}".` };
      const { leg, stop } = found;
      if (leg.status === "booked") return { reason: `${legName(leg)} is booked. Booked tickets are removed by hand, after cancelling with the provider.` };
      return {
        kind: p.kind,
        change: { kind: "remove_leg", legId: leg.id },
        summary: describeRemoveLeg(leg, stop?.city.name ?? null),
        ...routeBound,
        ...(leg.status === "held" ? { risk: `It removes ${legName(leg)}, which is held.` } : {}),
      };
    }

    case "choose_stay": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      const hotel = facts.hotels?.get(p.hotelId);
      if (!hotel) return { reason: `There is no hotel ${p.hotelId} in this trip.` };
      if (hotel.cityCode !== stop.city.code) return { reason: `${hotel.name} is in ${hotel.cityName ?? hotel.cityCode}, not ${stop.city.name}.` };
      const mine = stop.stays.find((st) => st.hotel.id === hotel.id);
      if (mine?.status === "chosen" || mine?.status === "booked") return { reason: `${hotel.name} is already ${mine.status} for ${stop.city.name}.` };
      const booked = stop.stays.find((st) => st.status === "booked" && st.hotel.id !== hotel.id);
      return {
        kind: p.kind,
        change: { kind: "choose_stay", stopId: stop.id, hotelId: hotel.id },
        summary: describeChooseStay(hotel.name, stop.city.name),
        ...routeBound,
        ...(booked ? { risk: `It replaces ${booked.hotel.name}, which is booked.` } : {}),
      };
    }

    case "add_note": {
      const stop = stopOf(p.stopId);
      if (!stop) return noStop(p.stopId);
      const note = p.note.trim();
      if ((stop.notes ?? "").split("\n").some((line) => line.trim() === note)) return { reason: `${stop.city.name}'s notes already say that.` };
      if (joinNote(stop.notes, note).length > NOTES_MAX) return { reason: `${stop.city.name}'s notes are full (${NOTES_MAX} characters).` };
      return { kind: p.kind, change: { kind: "add_note", stopId: stop.id, note }, summary: describeNote(stop.city.name, note), ...routeBound };
    }
  }
}

// --- stored proposals ------------------------------------------------------------

export function findProposal(turns: AssistantTurn[], proposalId: string): AssistantProposal | null {
  for (const t of turns) for (const p of t.proposals ?? []) if (p.id === proposalId) return p;
  return null;
}

/** Turns with one proposal replaced; the original array is left alone. */
export function updateProposal(turns: AssistantTurn[], proposalId: string, update: (p: AssistantProposal) => AssistantProposal): AssistantTurn[] {
  return turns.map((t) => (t.proposals?.some((p) => p.id === proposalId) ? { ...t, proposals: t.proposals.map((p) => (p.id === proposalId ? update(p) : p)) } : t));
}

/** Routes that open proposals were made against. */
export function openRouteIds(turns: AssistantTurn[]): string[] {
  return [...new Set(turns.flatMap((t) => (t.proposals ?? []).filter((p) => p.status === "open" && p.routeId).map((p) => p.routeId!)))];
}

/**
 * Marks open proposals stale when their route's version moved on (or the
 * route is gone: null). Returns null when nothing changed.
 */
export function markStale(turns: AssistantTurn[], versions: Map<string, number | null>): AssistantTurn[] | null {
  let changed = false;
  const out = turns.map((t) => {
    if (!t.proposals?.length) return t;
    const proposals = t.proposals.map((p) => {
      if (p.status !== "open" || !p.routeId || !versions.has(p.routeId)) return p;
      const now = versions.get(p.routeId);
      if (now === p.version) return p;
      changed = true;
      return { ...p, status: "stale" as const, note: now == null ? "That route was deleted." : PROPOSAL_STALE_MESSAGE };
    });
    return { ...t, proposals };
  });
  return changed ? out : null;
}

/**
 * After the member applies a suggestion, other open suggestions made against
 * the same version of that route move to the new version: the only change in
 * between is the one they just applied, and the API still checks each one.
 */
export function advanceVersions(turns: AssistantTurn[], routeId: string, from: number, to: number): AssistantTurn[] {
  if (from === to) return turns;
  return turns.map((t) =>
    t.proposals?.some((p) => p.status === "open" && p.routeId === routeId && p.version === from)
      ? { ...t, proposals: t.proposals.map((p) => (p.status === "open" && p.routeId === routeId && p.version === from ? { ...p, version: to } : p)) }
      : t,
  );
}
