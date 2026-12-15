import type { Role, TodoView } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";

/** What is stored on a Todo node; doneBy is JSON because Neo4j can't hold a list of maps (it's a list of ids, but kept JSON for symmetry). */
export interface TodoProps {
  id: string;
  title: string;
  notes: string | null;
  scope: "group" | "each";
  due: string | null;
  assignee: string | null;
  done: boolean;
  doneBy: string;
  doneAt: string | null;
  completedBy: string | null;
  createdBy: string;
  createdAt: string;
}

function toView(p: Record<string, unknown>): TodoView {
  let doneBy: string[] = [];
  try {
    const parsed = JSON.parse(String(p.doneBy ?? "[]"));
    doneBy = Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    doneBy = [];
  }
  return {
    id: String(p.id),
    title: String(p.title ?? ""),
    notes: p.notes ? String(p.notes) : null,
    scope: p.scope === "each" ? "each" : "group",
    due: p.due ? String(p.due) : null,
    assignee: p.assignee ? String(p.assignee) : null,
    done: p.done === true,
    doneBy,
    doneAt: p.doneAt ? String(p.doneAt) : null,
    completedBy: p.completedBy ? String(p.completedBy) : null,
    createdBy: String(p.createdBy ?? ""),
    createdAt: String(p.createdAt ?? ""),
  };
}

/** Trip to-dos: (:Todo)-[:FOR]->(:Trip). */
export function todosRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async list(tripId: string): Promise<TodoView[]> {
      const rows = await db.query<{ t: Record<string, unknown> }>(q("todos/list"), { tripId }, read);
      return rows.map((r) => toView(r.t));
    },
    async get(id: string, userId: string): Promise<{ todo: TodoView; tripId: string; role: Role | null } | null> {
      const [row] = await db.query<{ t: Record<string, unknown>; tripId: string; role: Role | null }>(q("todos/get"), { id, userId }, read);
      return row ? { todo: toView(row.t), tripId: String(row.tripId), role: row.role ?? null } : null;
    },
    async create(tripId: string, props: TodoProps): Promise<TodoView | null> {
      const [row] = await db.query<{ t: Record<string, unknown> }>(q("todos/create"), { tripId, props });
      return row ? toView(row.t) : null;
    },
    async update(id: string, props: Partial<TodoProps>): Promise<TodoView | null> {
      const [row] = await db.query<{ t: Record<string, unknown> }>(q("todos/update"), { id, props });
      return row ? toView(row.t) : null;
    },
    async remove(id: string): Promise<void> {
      await db.query(q("todos/delete"), { id });
    },
  };
}
