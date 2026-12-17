import type { ArriveMode } from "@gadaboo/rules";
import { z } from "zod";
import type { ChangeSetVia } from "./changes";
import type { HubRef, LegMode } from "./explorer";
import type { FoundPlace } from "./inbox";

/**
 * The Gadaboo agent: members ask about the trip in plain words and get answers
 * grounded in the trip graph and the web. For editors the agent also changes the
 * plan: small changes straight away (each with an Undo, see changes.ts), and
 * bigger ones as cards shown before and after that change the plan only when
 * they apply them.
 */

export const ASSISTANT_MAX_MESSAGE = 2000;

export const assistantAskBody = z.object({
  message: z.string().trim().min(1, "Ask a question").max(ASSISTANT_MAX_MESSAGE, `Keep questions under ${ASSISTANT_MAX_MESSAGE} characters`),
});
export type AssistantAskBody = z.infer<typeof assistantAskBody>;

/** Things in the trip an answer is about; they render as chips and filter the map. */
export interface AssistantRefs {
  stopIds: string[];
  activityIds: string[];
  legIds: string[];
  hotelIds: string[];
  cityCodes: string[];
}

export const emptyRefs = (): AssistantRefs => ({ stopIds: [], activityIds: [], legIds: [], hotelIds: [], cityCodes: [] });

/** A web page an answer quoted, from the web search tool. */
export interface AssistantCitation {
  url: string;
  title: string | null;
  citedText?: string | null;
}

/** A labelled reference chip: what the id is, in words. */
export interface AssistantRefLabel {
  kind: "stop" | "activity" | "leg" | "hotel" | "city";
  id: string;
  label: string;
}

export interface AssistantTurn {
  role: "user" | "assistant";
  text: string;
  at: string;
  /** Assistant turns: what the answer is about, the tools it used, the web pages it cited. */
  refs?: AssistantRefs;
  labels?: AssistantRefLabel[];
  citations?: AssistantCitation[];
  tools?: string[];
  /** Set when the answer stopped early (cut off, declined, or failed). */
  error?: string | null;
  /** Editors and owners only: changes the assistant suggested, each applied or dismissed by hand. */
  proposals?: AssistantProposal[];
  /** Editors and owners only: changes the agent made straight away, each with an Undo. */
  changes?: AssistantChangeCard[];
  /** Member turns: how it was asked. "voice": the text is what Gadaboo heard; "photo": a photo went with it. */
  input?: AssistantInput;
  /** Editors and owners: bookings read from a photo (a booking screenshot), each offered with "Save as booking". */
  bookings?: AssistantBookingOffer[];
  /** Viewers: changes written up for an editor, which the member can post in trip chat ("Ask the editors in chat"). */
  suggestions?: AssistantProposal[];
  /** The trip chat message the suggestions were posted as, once they were. */
  suggestionsPosted?: string | null;
}

/** How a member asked: typed (no value), spoken, or with a photo. */
export type AssistantInput = "voice" | "photo";

/**
 * A booking read from a photo sent to the agent, the way the trip inbox reads it. It waits in the trip's Inbox
 * until someone saves it (POST /inbox/:id/accept) or dismisses it.
 */
export interface AssistantBookingOffer {
  inboxItemId: string;
  kind: "leg" | "stay";
  /** "Flight CA123, Beijing to Chengdu, Tue 12 May". */
  summary: string;
  status: "open" | "saved" | "dismissed" | "failed";
  note?: string | null;
}

/** GET /trips/:id/assistant: my thread on this trip, and whether I can ask. */
export interface AssistantThread {
  enabled: boolean;
  /** Why asking is off: the demo account, or the assistant is switched off here. */
  reason: "demo" | "off" | null;
  dailyLimit: number;
  usedToday: number;
  turns: AssistantTurn[];
  /** Whether this member may get and apply suggested changes (editors and owners, never the demo). */
  canPropose?: boolean;
  /** This member's "Ask me first" setting: every change comes back as a card to approve. */
  askFirst?: boolean;
  /** Whether the agent makes this member's changes straight away (an editor, direct changes on, "Ask me first" off). */
  directChanges?: boolean;
}

/** PUT /trips/:id/assistant/settings: the member's own agent settings. */
export const assistantSettingsBody = z.object({ askFirst: z.boolean() });
export type AssistantSettingsBody = z.infer<typeof assistantSettingsBody>;
export interface AssistantSettings {
  askFirst: boolean;
  directChanges: boolean;
}

/** The message box's hint for members who can change the plan. */
export const ASSISTANT_PLACEHOLDER = "Tell me what to change, or ask anything";

/** Server-sent events from POST /trips/:id/assistant, one JSON object per `data:` line. */
export type AssistantEvent =
  /** A voice message: what Gadaboo heard, sent first, shown as the member's own message. */
  | { type: "transcript"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; label: string }
  | { type: "done"; turn: AssistantTurn; usedToday: number }
  | { type: "error"; message: string };

/** Voice messages to the agent and trip chat are cut off at this many seconds. */
export const VOICE_MAX_SECONDS = 30;

/** What the mic button says when the browser was told not to let Gadaboo use the microphone. */
export const MIC_DENIED_HELP = "Gadaboo can't use your microphone. Allow it in your browser's site settings (the icon next to the address), then try again.";

/** What the agent panel says when a voice message had no words in it. */
export const NOTHING_HEARD = "I couldn't hear anything in that. Try again, a little closer to the mic.";

export const ASSISTANT_SUGGESTIONS = [
  "What's still unbooked?",
  "Which days are free?",
  "Is there a train from Chengdu to Chongqing?",
  "What's near our Tokyo hotel?",
] as const;

/** Map node ids for "Show on map": act:<id>, stop:<id>, leg:<id>, hotel:<id>, city:<code>. */
export function assistantFocusIds(refs: AssistantRefs): string[] {
  return [
    ...refs.stopIds.map((id) => `stop:${id}`),
    ...refs.activityIds.map((id) => `act:${id}`),
    ...refs.legIds.map((id) => `leg:${id}`),
    ...refs.hotelIds.map((id) => `hotel:${id}`),
    ...refs.cityCodes.map((code) => `city:${code}`),
  ];
}

export const hasRefs = (refs: AssistantRefs | undefined | null): refs is AssistantRefs =>
  Boolean(refs && (refs.stopIds.length || refs.activityIds.length || refs.legIds.length || refs.hotelIds.length || refs.cityCodes.length));

// --- suggested changes (editors) ---------------------------------------------

/** At most this many suggested changes per answer. */
export const ASSISTANT_MAX_PROPOSALS = 5;

export const ASSISTANT_PROPOSAL_KINDS = [
  "add_activity",
  "plan_activity",
  "set_nights",
  "add_stop",
  "add_leg",
  "remove_stop",
  "reorder_stops",
  "move_nights",
  "set_arrive_mode",
  "unplan_activity",
  "schedule_activity",
  "patch_leg",
  "remove_leg",
  "choose_stay",
  "add_note",
] as const;
export type AssistantProposalKind = (typeof ASSISTANT_PROPOSAL_KINDS)[number];

/**
 * open: waiting for Apply or Dismiss; applied / dismissed: done; stale: the
 * route changed after it was suggested, so it must be asked for again;
 * failed: Apply ran and the API refused it (the note says why).
 */
export type AssistantProposalStatus = "open" | "applied" | "dismissed" | "stale" | "failed";

/** Exactly what Apply sends through the normal API, checked when it was suggested. */
export type AssistantChange =
  | {
      kind: "add_activity";
      cityCode: string;
      title: string;
      tags: string[];
      note: string | null;
      url: string | null;
      /** What the place lookup found (links, and a pin only when it was confident). */
      place?: FoundPlace | null;
    }
  | { kind: "plan_activity"; stopId: string; activityId: string; day?: number; startTime?: string; durationMin?: number }
  | { kind: "set_nights"; stopId: string; nights: number }
  | { kind: "add_stop"; cityCode: string; afterStopId: string | null; nights: number }
  | {
      kind: "add_leg";
      stopId: string;
      mode: LegMode;
      from: HubRef;
      to: HubRef;
      operator: string | null;
      number: string | null;
      departAt: string | null;
      arriveAt: string | null;
      status: "idea";
    }
  | { kind: "remove_stop"; stopId: string }
  /** Every stop of the route, in the new order. */
  | { kind: "reorder_stops"; stopIds: string[] }
  /** Takes `nights` from one stop and gives them to another. */
  | { kind: "move_nights"; fromStopId: string; toStopId: string; nights: number }
  | { kind: "set_arrive_mode"; stopId: string; arriveMode: ArriveMode; arriveNote?: string }
  | { kind: "unplan_activity"; stopId: string; activityId: string }
  /** Puts a planned (or not yet planned) activity on a day of the stop, optionally at a time. */
  | { kind: "schedule_activity"; stopId: string; activityId: string; day: number; startTime?: string; durationMin?: number }
  /** Changes an unbooked ticket's details; null clears a field. */
  | { kind: "patch_leg"; legId: string; patch: AssistantLegPatch }
  | { kind: "remove_leg"; legId: string }
  | { kind: "choose_stay"; stopId: string; hotelId: string }
  /** Adds a line to the stop's notes. */
  | { kind: "add_note"; stopId: string; note: string };

export interface AssistantLegPatch {
  operator?: string | null;
  number?: string | null;
  departAt?: string | null;
  arriveAt?: string | null;
  priceCad?: number | null;
}

/**
 * One line of a before/after view. before null: the line is new; after null:
 * it goes; both equal: it stays as it is (shown for context).
 */
export interface AssistantDiffRow {
  before: string | null;
  after: string | null;
}

/** What a suggestion changes, as the part of the plan it touches looks now and after Apply. */
export interface AssistantDiff {
  /** The part of the plan shown: "Route stops", "Day 3 in Tokyo", "Kyoto ideas". */
  title: string;
  rows: AssistantDiffRow[];
  /** Lines left out for length, such as "4 more ideas unchanged". */
  more?: string | null;
}

/** Where to look at an applied change. */
export type AssistantProposalTarget =
  | { kind: "route"; routeId: string }
  | { kind: "itinerary"; routeId: string }
  | { kind: "map"; focus: string[] };

export interface AssistantProposal {
  id: string;
  kind: AssistantProposalKind;
  /** The route and route version it was suggested against; null for library-only changes (new activity ideas). */
  routeId: string | null;
  version: number | null;
  /** What will change, in words: "Tokyo: 4 → 5 nights". */
  summary: string;
  /** A second line, such as the links the place lookup found. */
  detail?: string | null;
  /**
   * The plan before and after this change: as it was when suggested, and worked out again while it is
   * open when another suggestion on the same route, or another new idea for the same city, is applied.
   * Absent on older suggestions.
   */
  diff?: AssistantDiff | null;
  status: AssistantProposalStatus;
  /** Why it failed or went stale, or what applying did. */
  note?: string | null;
  change: AssistantChange;
  /** Set once applied: where the change can be seen. */
  target?: AssistantProposalTarget | null;
  appliedAt?: string | null;
  /** Why the agent asked before making this change itself ("It removes a stop."). */
  ask?: string | null;
  /** Set once applied: the change set it made, which History can undo. */
  changeSetId?: string | null;
}

/**
 * A change the agent made straight away: one change set, however many
 * changes it holds. Shown in the answer with the before and after, and Undo.
 */
export interface AssistantChangeCard {
  changeSetId: string;
  routeId: string | null;
  /** "Added Chengdu for 2 nights after Chongqing. You're now home on Jun 14, one day later." */
  summary: string;
  /** One line per change. */
  lines: string[];
  diffs: AssistantDiff[];
  status: "applied" | "undone";
  via: ChangeSetVia;
  /** What else happened (a pin to check, the plan having changed while the agent worked). */
  note?: string | null;
  undoneAt?: string | null;
}

/** POST /trips/:id/assistant/proposals/:proposalId/apply and .../dismiss. */
export interface AssistantProposalResult {
  proposal: AssistantProposal;
}

/** What Apply says when the route changed after the suggestion was made. */
export const PROPOSAL_STALE_MESSAGE = "The plan changed; ask again.";
