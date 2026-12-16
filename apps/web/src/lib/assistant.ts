import type { AssistantDiffRow, AssistantProposal, AssistantProposalTarget, AssistantRefLabel, AssistantThread } from "@gadaboo/contracts";
import { routeHref } from "./routes";

/** The Gadaboo agent's pure helpers, shared by the panel and its tests. */

export const threadKey = (tripId: string) => ["assistant", tripId] as const;

/** The Map tab focused on one or more references (its ?focus= takes map node ids). */
export const mapHref = (tripId: string, ids: readonly string[]) => `/trips/${tripId}/map?focus=${ids.map(encodeURIComponent).join(",")}`;

/** A reference's node id on the map. */
export const nodeId = (l: Pick<AssistantRefLabel, "kind" | "id">) =>
  ({ stop: `stop:${l.id}`, activity: `act:${l.id}`, leg: `leg:${l.id}`, hotel: `hotel:${l.id}`, city: `city:${l.id}` })[l.kind];

/** Where to look at an applied suggestion. */
export function targetLink(tripId: string, target: AssistantProposalTarget): { href: string; label: string } {
  switch (target.kind) {
    case "route":
      return { href: routeHref(tripId, target.routeId), label: "Open the route" };
    case "itinerary":
      return { href: `/trips/${tripId}/itinerary?route=${encodeURIComponent(target.routeId)}`, label: "See the itinerary" };
    case "map":
      return { href: mapHref(tripId, target.focus), label: "Show on map" };
  }
}

/** The thread with one suggestion replaced by its new state (after Apply or Dismiss). */
export function withProposal(thread: AssistantThread | undefined, next: AssistantProposal): AssistantThread | undefined {
  if (!thread) return thread;
  return {
    ...thread,
    turns: thread.turns.map((t) => (t.proposals?.some((p) => p.id === next.id) ? { ...t, proposals: t.proposals.map((p) => (p.id === next.id ? next : p)) } : t)),
  };
}

/** The cached answers an applied suggestion can change (live updates skip your own changes, so the panel refreshes them). */
export function keysAfter(tripId: string, proposal: Pick<AssistantProposal, "kind">): (readonly string[])[] {
  const always = [["trip", tripId], ["route"], ["library"], ["graph"]];
  return proposal.kind === "add_activity" ? [...always, ["trip-activities"]] : [...always, ["compare"], ["bookings"]];
}

/** How a before/after line changed: it stays, it is new, it goes, or it is different after. */
export type DiffKind = "same" | "added" | "removed" | "changed";

export function diffKind(row: AssistantDiffRow): DiffKind {
  if (row.before === null) return "added";
  if (row.after === null) return "removed";
  return row.before === row.after ? "same" : "changed";
}

/** Where the panel remembers whether it was opened full screen. */
export const EXPANDED_KEY = "trippr-agent-expanded";
