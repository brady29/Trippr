import type { ExpenseView, LedgerPerson, SplitBody } from "@gadaboo/contracts";
import type { ExpenseCategory, Share, SplitMode } from "@gadaboo/rules";
import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { cypher } from "./queries";

/** What is stored on an Expense node. `shares` is JSON because Neo4j can't store a list of maps. */
export interface ExpenseProps {
  id: string;
  kind: "expense" | "settlement";
  title: string;
  amount: number;
  currency: string;
  rate: number;
  ledgerAmount: number;
  paidBy: string;
  date: string;
  category: ExpenseCategory;
  splitMode: SplitMode;
  /** The split as it was asked for (JSON SplitBody), so a change of amount can apply it again. */
  split: string;
  shares: string;
  notes: string | null;
  source: string | null;
  /** The id a device gave an expense it queued offline, so a resend isn't saved twice. */
  clientRef?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface LedgerSettings {
  currency: string;
  guests: LedgerPerson[];
}

const num = (v: unknown) => (typeof v === "number" ? v : Number(v));

function parseShares(raw: unknown): Share[] {
  try {
    const list = JSON.parse(String(raw ?? "[]")) as Share[];
    return Array.isArray(list) ? list.map((s) => ({ personId: String(s.personId), cents: num(s.cents) })) : [];
  } catch {
    return [];
  }
}

function parseSplit(raw: unknown): SplitBody | null {
  try {
    const split = JSON.parse(String(raw ?? "null")) as SplitBody | null;
    return split && typeof split === "object" && "mode" in split ? split : null;
  } catch {
    return null;
  }
}

export function toExpenseView(p: Record<string, unknown>): ExpenseView {
  return {
    id: String(p.id),
    kind: p.kind === "settlement" ? "settlement" : "expense",
    title: String(p.title ?? ""),
    amount: num(p.amount),
    currency: String(p.currency),
    rate: num(p.rate ?? 1),
    ledgerAmount: num(p.ledgerAmount),
    paidBy: String(p.paidBy),
    date: String(p.date),
    category: (p.category as ExpenseCategory) ?? "other",
    splitMode: (p.splitMode as SplitMode) ?? "equal",
    split: parseSplit(p.split),
    shares: parseShares(p.shares),
    notes: p.notes == null || p.notes === "" ? null : String(p.notes),
    source: p.source == null || p.source === "" ? null : String(p.source),
    createdBy: String(p.createdBy ?? ""),
    createdAt: String(p.createdAt ?? ""),
    updatedAt: String(p.updatedAt ?? p.createdAt ?? ""),
    version: num(p.version ?? 0),
  };
}

/**
 * Shared expenses: (:Expense)-[:FOR]->(:Trip). The trip holds its ledger
 * currency and the guests (travellers without an account yet).
 */
export function expensesRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async list(tripId: string): Promise<ExpenseView[]> {
      const rows = await db.query<{ e: Record<string, unknown> }>(q("expenses/list"), { tripId }, read);
      return rows
        .map((r) => toExpenseView(r.e))
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    },
    async get(id: string): Promise<{ expense: ExpenseView; tripId: string } | null> {
      const [row] = await db.query<{ e: Record<string, unknown>; tripId: string }>(q("expenses/get"), { id }, read);
      return row ? { expense: toExpenseView(row.e), tripId: String(row.tripId) } : null;
    },
    /** The expense a device already sent under `clientRef`, if any. */
    async byClientRef(tripId: string, clientRef: string): Promise<ExpenseView | null> {
      const rows = await db.query<{ e: Record<string, unknown> }>(q("expenses/list"), { tripId }, read);
      const hit = rows.find((r) => r.e.clientRef === clientRef);
      return hit ? toExpenseView(hit.e) : null;
    },
    async create(tripId: string, props: ExpenseProps): Promise<ExpenseView | null> {
      const [row] = await db.query<{ e: Record<string, unknown> }>(q("expenses/create"), { tripId, props });
      return row ? toExpenseView(row.e) : null;
    },
    /** Null when the version is stale (someone else changed it first). */
    async update(id: string, version: number, props: Partial<ExpenseProps>): Promise<ExpenseView | null> {
      const [row] = await db.query<{ e: Record<string, unknown> }>(q("expenses/update"), { id, version, props: { ...props, updatedAt: nowIso() } });
      return row ? toExpenseView(row.e) : null;
    },
    async remove(id: string): Promise<void> {
      await db.query(q("expenses/delete"), { id });
    },
    async reassign(id: string, paidBy: string, shares: Share[], split: SplitBody | null): Promise<void> {
      await db.query(q("expenses/reassign"), { id, paidBy, shares: JSON.stringify(shares), split: JSON.stringify(split), now: nowIso() });
    },
    async settings(tripId: string): Promise<LedgerSettings | null> {
      const [row] = await db.query<{ currency: string | null; guests: string | null }>(q("expenses/settings"), { tripId }, read);
      if (!row) return null;
      let guests: LedgerPerson[] = [];
      try {
        const parsed = JSON.parse(row.guests ?? "[]") as { id: string; name: string }[];
        guests = parsed.map((g) => ({ id: String(g.id), name: String(g.name), kind: "guest" }));
      } catch {
        guests = [];
      }
      return { currency: row.currency ?? "CAD", guests };
    },
    async saveSettings(tripId: string, settings: LedgerSettings): Promise<void> {
      await db.query(q("expenses/settings-set"), {
        tripId,
        currency: settings.currency,
        guests: JSON.stringify(settings.guests.map((g) => ({ id: g.id, name: g.name }))),
      });
    },
    async role(expenseId: string, userId: string) {
      const [row] = await db.query<{ tripId: string; role: "owner" | "editor" | "viewer" | null }>(q("access/expense-role"), { expenseId, userId }, read);
      return row ?? null;
    },
  };
}
