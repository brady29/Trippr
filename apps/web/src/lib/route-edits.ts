import type { StopView } from "@gadaboo/contracts";

/**
 * The route editor's small decisions, kept out of the page so they can be
 * tested: what a move is called, how to undo a nights change, what a drag
 * would do, and what the change bar says.
 */

/** "Moved Kyoto after Osaka", or "to the start", for the change bar and Undo. */
export function moveLabel(stops: readonly Pick<StopView, "id" | "city">[], stopIds: readonly string[], movedId: string): string {
  const at = stopIds.indexOf(movedId);
  const name = (id?: string) => stops.find((s) => s.id === id)?.city.name;
  const moved = name(movedId);
  return at === 0 ? `Moved ${moved} to the start` : `Moved ${moved} after ${name(stopIds[at - 1])}`;
}

/** The order a drag would give: `active` taken out and put where `over` is. */
export function dragOrder(ids: readonly string[], active: string, over: string): string[] {
  const from = ids.indexOf(active);
  const to = ids.indexOf(over);
  if (from < 0 || to < 0) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/** One step up or down the list; null at either end. */
export function stepOrder(ids: readonly string[], index: number, delta: number): string[] | null {
  const to = index + delta;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return null;
  return dragOrder(ids, ids[index]!, ids[to]!);
}

/** The edit that puts the nights back as they were before `changes`. */
export function nightsInverse(stops: readonly Pick<StopView, "id" | "nights">[], changes: readonly { stopId: string }[]): { stopId: string; nights: number }[] {
  return changes.map((c) => {
    const stop = stops.find((s) => s.id === c.stopId);
    if (!stop) throw new Error(`No stop ${c.stopId} on this route`);
    return { stopId: c.stopId, nights: stop.nights };
  });
}

export interface ChangeBarState {
  message: string;
  canUndo: boolean;
}

/** What the change bar says: waiting for the connection wins over the last change's message. */
export function changeBar(input: { paused: boolean; notice: string | null; undoable: number }): ChangeBarState | null {
  if (input.paused) return { message: "You're offline. I'll save your changes, in order, when you're back online. Keep planning.", canUndo: false };
  if (input.notice) return { message: input.notice, canUndo: input.undoable > 0 };
  return null;
}

/** The undo stack keeps the last 20 of this session's own edits. */
export function pushUndo<T>(stack: readonly T[], entry: T, limit = 20): T[] {
  return [...stack, entry].slice(-limit);
}
