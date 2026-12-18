import type {
  AssistantChangeCard,
  AssistantDiffRow,
  AssistantProposal,
  AssistantProposalTarget,
  AssistantRefLabel,
  AssistantThread,
  ChangeSetView,
} from "@gadaboo/contracts";
import { keys, staleAfter, type Change, type QueryKey } from "./query-keys";
import { routeHref } from "./routes";

/** The Gadaboo agent's pure helpers, shared by the panel and its tests. */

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
export function keysAfter(tripId: string, proposal: Pick<AssistantProposal, "kind">): QueryKey[] {
  return staleAfter(proposalChange(tripId, proposal));
}

/** What applying a suggestion changed, in the terms the cache goes by. */
export function proposalChange(tripId: string, proposal: Pick<AssistantProposal, "kind">): Change {
  // A suggestion doesn't say which Route it changed, so every cached Route is refreshed.
  return proposal.kind === "add_activity" ? { kind: "idea", tripId } : { kind: "route", tripId };
}

/** The thread with one change card marked undone (after its Undo). */
export function withChangeUndone(thread: AssistantThread | undefined, changeSetId: string, undoneAt: string): AssistantThread | undefined {
  if (!thread) return thread;
  const mark = (c: AssistantChangeCard): AssistantChangeCard => (c.changeSetId === changeSetId ? { ...c, status: "undone", undoneAt } : c);
  return { ...thread, turns: thread.turns.map((t) => (t.changes?.some((c) => c.changeSetId === changeSetId) ? { ...t, changes: t.changes.map(mark) } : t)) };
}

/** The cached answers a change or its undo can change (live updates skip your own changes, so the page refreshes them). */
/**
 * `holdsThread`: the caller is writing the conversation into the cache itself (an answer still streaming in), so it is
 * not refetched over it.
 */
export function keysAfterChange(tripId: string, { holdsThread = false }: { holdsThread?: boolean } = {}): QueryKey[] {
  return staleAfter({ kind: "changeSet", tripId }, holdsThread ? { holds: [keys.assistantThread(tripId)] } : {});
}

/** "Undone by Sam" or "Undone", for the History sheet. */
export function undoneLine(cs: Pick<ChangeSetView, "undoneAt" | "undoneBy">): string | null {
  if (!cs.undoneAt) return null;
  return cs.undoneBy ? `Undone by ${cs.undoneBy.name}` : "Undone";
}

/** The toast for a change someone else made through Gadaboo: "Gadaboo added Chengdu for Sam". */
export function changeToastText(summary: string, actorName: string, undone: boolean): string {
  if (undone) return `${actorName} undid a change: ${firstSentence(summary)}`;
  const first = firstSentence(summary).replace(/\.$/, "");
  return `Gadaboo ${first.charAt(0).toLowerCase()}${first.slice(1)} for ${actorName}`;
}

const firstSentence = (text: string) => text.split(/(?<=\.)\s/)[0] ?? text;

/** How a before/after line changed: it stays, it is new, it goes, or it is different after. */
export type DiffKind = "same" | "added" | "removed" | "changed";

export function diffKind(row: AssistantDiffRow): DiffKind {
  if (row.before === null) return "added";
  if (row.after === null) return "removed";
  return row.before === row.after ? "same" : "changed";
}

/** Where the panel remembers whether it was opened full screen. */
export const EXPANDED_KEY = "trippr-agent-expanded";
