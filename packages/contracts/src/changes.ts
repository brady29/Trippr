import { z } from "zod";
import type { RouteView } from "./dto";

/**
 * Change sets: every change the agent makes to a route, recorded with its
 * inverse so anyone who could have made it can undo it from the History
 * sheet or the change card. Only the server keeps the operations themselves.
 */

/** Where a change came from: the agent panel, trip chat, or a voice message. */
export const CHANGE_SET_VIAS = ["agent", "chat", "voice"] as const;
export type ChangeSetVia = (typeof CHANGE_SET_VIAS)[number];

export interface ChangeSetView {
  id: string;
  tripId: string;
  routeId: string | null;
  routeName: string | null;
  /** Who asked for the change. */
  actor: { id: string; name: string };
  via: ChangeSetVia;
  summary: string;
  /** One line per change. */
  lines: string[];
  createdAt: string;
  undoneAt: string | null;
  undoneBy: { id: string; name: string } | null;
  /** Whether the asking member can undo it now. */
  canUndo: boolean;
  /** Why it can't be undone now (a later change, a deleted route), when it isn't undone yet. */
  blocked: string | null;
}

/** GET /trips/:id/changesets?limit=20, newest first. */
export interface ChangeSetList {
  changeSets: ChangeSetView[];
}

export const changeSetListQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) });

/** POST /changesets/:id/undo. */
export interface ChangeSetUndoResult {
  changeSet: ChangeSetView;
  /** The route as it is after the undo; null for changes that touched only a city's ideas. */
  route: RouteView | null;
  /** What happened, in words: "Undone: Added Chengdu for 2 nights." */
  note: string;
}

/** Undo needs the route as the change left it. */
export const UNDO_CONFLICT_MESSAGE = "The route changed after this. Undo the later change first, or fix it by hand.";

/** "Changed by Gadaboo for Sam", the line every member sees in History. */
export const changedByLine = (cs: Pick<ChangeSetView, "actor" | "via">) =>
  cs.via === "chat" ? `Changed by Gadaboo in chat for ${cs.actor.name}` : `Changed by Gadaboo for ${cs.actor.name}`;

/**
 * The live event (GET /trips/:id/live, `change` with kind "changeset") sent
 * when the agent changed a route for someone, or someone undid it, so open
 * pages can say so with an Undo.
 */
export interface ChangeSetLive {
  kind: "changeset";
  changeSetId: string;
  routeId: string | null;
  summary: string;
  /** Who it was for; for an undo, who undid it. */
  actorName: string;
  via: ChangeSetVia;
  undone: boolean;
}
