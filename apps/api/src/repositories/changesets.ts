import type { ChangeSetVia } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num, optNum, parseJson, str } from "./util";

/** A change set as stored, with who made it and its route as it is now. */
export interface StoredChangeSet {
  id: string;
  tripId: string;
  routeId: string | null;
  actorId: string;
  actorName: string;
  via: ChangeSetVia;
  summary: string;
  lines: string[];
  /** The operations that ran, in order (services/changesets/ops.ts). */
  ops: unknown[];
  /** What undoes them, in the order to run. */
  inverse: unknown[];
  /** The route's version before and after the change; null for changes to a city's ideas only. */
  versionBefore: number | null;
  versionAfter: number | null;
  createdAt: string;
  undoneAt: string | null;
  undoneBy: string | null;
  undoneByName: string | null;
  /** The route version its undo left. */
  undoneVersion: number | null;
  routeName: string | null;
  /** The route's version now; null when the route is gone. */
  routeVersion: number | null;
}

export interface NewChangeSet {
  id: string;
  tripId: string;
  routeId: string | null;
  actorId: string;
  via: ChangeSetVia;
  summary: string;
  lines: string[];
  ops: unknown[];
  inverse: unknown[];
  versionBefore: number | null;
  versionAfter: number | null;
  createdAt: string;
}

type Row = { c: Record<string, unknown>; actorName: unknown; undoneByName: unknown; routeName: unknown; routeVersion: unknown };

function fromRow(row: Row): StoredChangeSet {
  const c = row.c;
  return {
    id: String(c.id),
    tripId: String(c.tripId),
    routeId: str(c.routeId),
    actorId: String(c.actorId),
    actorName: str(row.actorName) ?? "Someone",
    via: (str(c.via) ?? "agent") as ChangeSetVia,
    summary: String(c.summary ?? ""),
    lines: parseJson<string[]>(c.linesJson) ?? [],
    ops: parseJson<unknown[]>(c.opsJson) ?? [],
    inverse: parseJson<unknown[]>(c.inverseJson) ?? [],
    versionBefore: optNum(c.versionBefore),
    versionAfter: optNum(c.versionAfter),
    createdAt: String(c.createdAt),
    undoneAt: str(c.undoneAt),
    undoneBy: str(c.undoneBy),
    undoneByName: str(row.undoneByName),
    undoneVersion: optNum(c.undoneVersion),
    routeName: str(row.routeName),
    routeVersion: row.routeVersion == null ? null : num(row.routeVersion),
  };
}

/**
 * (:User)-[:MADE]->(:ChangeSet {id, tripId, routeId, actorId, via, summary, linesJson, opsJson, inverseJson,
 * versionBefore, versionAfter, createdAt, undoneAt, undoneBy})-[:ON]->(:Route): every change the agent made,
 * with what undoes it.
 */
export function changeSetsRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async create(cs: NewChangeSet): Promise<void> {
      const props: Record<string, unknown> = {
        id: cs.id,
        tripId: cs.tripId,
        actorId: cs.actorId,
        via: cs.via,
        summary: cs.summary,
        linesJson: JSON.stringify(cs.lines),
        opsJson: JSON.stringify(cs.ops),
        inverseJson: JSON.stringify(cs.inverse),
        createdAt: cs.createdAt,
      };
      // Graph properties can't hold null: absent means none.
      if (cs.routeId) props.routeId = cs.routeId;
      if (cs.versionBefore != null) props.versionBefore = cs.versionBefore;
      if (cs.versionAfter != null) props.versionAfter = cs.versionAfter;
      await db.query(q("changesets/create"), { actorId: cs.actorId, routeId: cs.routeId ?? "", props });
    },

    async get(id: string): Promise<StoredChangeSet | null> {
      const [row] = await db.query<Row>(q("changesets/get"), { id }, read);
      return row?.c ? fromRow(row) : null;
    },

    async list(tripId: string, limit: number): Promise<StoredChangeSet[]> {
      const rows = await db.query<Row>(q("changesets/list"), { tripId, limit }, read);
      return rows.filter((r) => r.c).map(fromRow);
    },

    /** False when it was already undone (by someone else, a moment ago). */
    /** Claims the change set for one undo; false when it is undone already or another undo is running it. */
    async claimUndo(id: string, now: string, staleBefore: string): Promise<boolean> {
      const rows = await db.query(q("changesets/claim-undo"), { id, now, staleBefore });
      return rows.length > 0;
    },

    /** Lets go of a claim when the undo didn't happen. */
    async releaseUndo(id: string): Promise<void> {
      await db.query(q("changesets/release-undo"), { id });
    },

    async markUndone(id: string, userId: string, now: string, version: number | null): Promise<boolean> {
      const rows = await db.query(q("changesets/undone"), { id, userId, now, version });
      return rows.length > 0;
    },

    /** When each of these was undone (null: it wasn't); ids that are gone are left out. */
    async undoneAt(ids: string[]): Promise<Map<string, string | null>> {
      if (!ids.length) return new Map();
      const rows = await db.query<{ id: string; undoneAt: unknown }>(q("changesets/states"), { ids }, read);
      return new Map(rows.map((r) => [String(r.id), str(r.undoneAt)]));
    },

    /** Deletes change sets made before `before` (an ISO date); returns how many went. */
    async prune(before: string): Promise<number> {
      const [row] = await db.query<{ deleted: unknown }>(q("changesets/prune"), { before });
      return num(row?.deleted);
    },
  };
}

export type ChangeSetsRepository = ReturnType<typeof changeSetsRepository>;
