import {
  expenseBody,
  expensePatchBody,
  guestBody,
  hasRole,
  ledgerSettingsBody,
  mergeGuestBody,
  settlementBody,
  type ExpenseView,
  type FxRatesView,
  type LedgerPerson,
  type LedgerView,
  type SplitBody,
} from "@gadaboo/contracts";
import { formatMoney } from "@gadaboo/rules";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import type { AuthUser } from "../auth";
import { namesFor } from "../demo";
import { AppError, badRequest, forbidden, notFound } from "../errors";
import { newId, nowIso } from "../ids";
import type { Repositories } from "../repositories";
import type { ExpenseProps } from "../repositories/expenses";
import { buildLedger, expenseFields, ledgerCsv } from "../services/ledger";

const idParams = z.object({ id: z.string().min(1) });

/** Add up entries for the same person. */
function mergeBy(list: { personId: string; n: number }[]) {
  const map = new Map<string, number>();
  for (const x of list) map.set(x.personId, (map.get(x.personId) ?? 0) + x.n);
  return [...map].map(([personId, n]) => ({ personId, n }));
}

/**
 * Moves everything one person paid and owes on a trip's ledger to another (a ledger guest who joined, or a guest
 * account that signed up): who paid, the shares (added up when both were in a split) and the split as asked for.
 * Returns how many expenses changed.
 */
export async function movePersonInLedger(repos: Pick<Repositories, "expenses">, tripId: string, fromId: string, toId: string): Promise<number> {
  const guestId = fromId;
  const userId = toId;
  let moved = 0;
  for (const e of await repos.expenses.list(tripId)) {
    if (e.paidBy !== guestId && !e.shares.some((s) => s.personId === guestId)) continue;
    // If both were in the split, their shares add up.
    const merged = new Map<string, number>();
    for (const s of e.shares) {
      const pid = s.personId === guestId ? userId : s.personId;
      merged.set(pid, (merged.get(pid) ?? 0) + s.cents);
    }
    const shares = [...merged].map(([personId, cents]) => ({ personId, cents }));
    // The split as asked for, with the guest replaced; when both were in it, the exact amounts the stored shares hold.
    const split: SplitBody | null = !e.split
      ? null
      : e.split.mode === "equal"
        ? e.split.people.includes(userId) && e.split.people.includes(guestId)
          ? { mode: "shares", weights: shares.map((s) => ({ personId: s.personId, weight: s.personId === userId ? 2 : 1 })) }
          : { mode: "equal", people: e.split.people.map((p) => (p === guestId ? userId : p)) }
        : e.split.mode === "shares"
          ? { mode: "shares", weights: mergeBy(e.split.weights.map((w) => ({ personId: w.personId === guestId ? userId : w.personId, n: w.weight }))).map((w) => ({ personId: w.personId, weight: w.n })) }
          : { mode: "exact", amounts: mergeBy(e.split.amounts.map((a) => ({ personId: a.personId === guestId ? userId : a.personId, n: a.amount }))).map((a) => ({ personId: a.personId, amount: a.n })) };
    await repos.expenses.reassign(e.id, e.paidBy === guestId ? userId : e.paidBy, shares, split);
    moved++;
  }
  return moved;
}

const guestParams = z.object({ id: z.string().min(1), guestId: z.string().min(1) });

const staleExpense = (currentVersion?: number) =>
  new AppError(409, "version_conflict", "Someone changed this expense since you opened it. Look again and retry.", { currentVersion });

/**
 * Shared expenses: who paid for what, everyone's balance, and the payments
 * that settle the group up. Any member can look; editors record and change.
 */
export function expenseRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards } = ctx;

  async function peopleOf(tripId: string) {
    const [members, settings] = await Promise.all([repos.trips.members(tripId), repos.expenses.settings(tripId)]);
    if (!settings) throw notFound("Trip");
    const people: LedgerPerson[] = [...members.map((m) => ({ id: m.id, name: m.name, kind: "member" as const })), ...settings.guests];
    return { people, settings, ids: new Set(people.map((p) => p.id)) };
  }

  async function ledger(tripId: string, canEdit: boolean): Promise<LedgerView> {
    const [{ people, settings }, expenses] = await Promise.all([peopleOf(tripId), repos.expenses.list(tripId)]);
    return buildLedger(tripId, settings.currency, people, expenses, canEdit);
  }

  async function expenseGuard(user: AuthUser, expenseId: string) {
    const row = await repos.expenses.role(expenseId, user.id);
    if (!row || !row.role) throw notFound("Expense");
    if (!hasRole(row.role, "editor")) throw forbidden("This needs the editor role on the trip");
    return row.tripId;
  }

  /** The rates the expense form starts from: the Bank of Canada's latest, or the built-in table. */
  app.get("/fx", async (req): Promise<FxRatesView> => {
    ctx.user(req);
    return ctx.fx.current();
  });

  app.get("/trips/:id/expenses", async (req): Promise<LedgerView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "viewer");
    const view = await ledger(id, hasRole(role, "editor") && !user.isDemo);
    return { ...view, people: namesFor(user, view.people) };
  });

  app.get("/trips/:id/expenses.csv", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    const view = await ledger(id, false);
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="gadaboo-expenses-${id}.csv"`);
    return ledgerCsv(view, (amount, currency) => formatMoney(amount, currency, { code: false }).replace(/,/g, ""));
  });

  app.post("/trips/:id/expenses", { config: { demoMessage: "The demo can't record expenses" } }, async (req, reply): Promise<ExpenseView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    const body = ctx.parse(expenseBody, req.body);
    // A device resending an expense it queued offline (its first try may have arrived): answer with the saved one.
    if (body.clientRef) {
      const already = await repos.expenses.byClientRef(id, body.clientRef);
      if (already) return already;
    }
    const { settings, ids } = await peopleOf(id);
    if (!ids.has(body.paidBy)) throw badRequest("Whoever paid has to be on this trip's ledger");
    const rates = body.currency !== settings.currency && !body.rate ? await ctx.fx.current() : undefined;
    const fields = expenseFields(body, settings.currency, ids, rates);
    const now = nowIso();
    const props: ExpenseProps = {
      id: newId("ex"),
      kind: "expense",
      title: body.title,
      amount: body.amount,
      currency: body.currency,
      rate: fields.rate,
      ledgerAmount: fields.ledgerAmount,
      paidBy: body.paidBy,
      date: body.date,
      category: body.category,
      splitMode: fields.splitMode,
      split: JSON.stringify(body.split),
      shares: JSON.stringify(fields.shares),
      notes: body.notes ?? null,
      source: body.source ?? null,
      ...(body.clientRef ? { clientRef: body.clientRef } : {}),
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
      version: 0,
    };
    const created = await repos.expenses.create(id, props);
    if (!created) throw notFound("Trip");
    ctx.notify(id, { kind: "expenses" }, user.id);
    reply.status(201);
    return created;
  });

  app.patch("/expenses/:id", async (req): Promise<ExpenseView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const tripId = await expenseGuard(user, id);
    const body = ctx.parse(expensePatchBody, req.body);
    const found = await repos.expenses.get(id);
    if (!found) throw notFound("Expense");
    const current = found.expense;
    if (current.version !== body.version) throw staleExpense(current.version);
    const { settings, ids } = await peopleOf(tripId);
    const paidBy = body.paidBy ?? current.paidBy;
    if (!ids.has(paidBy)) throw badRequest("Whoever paid has to be on this trip's ledger");

    const props: Partial<ExpenseProps> = { paidBy };
    if (body.title !== undefined) props.title = body.title;
    if (body.date !== undefined) props.date = body.date;
    if (body.category !== undefined) props.category = body.category;
    if (body.notes !== undefined) props.notes = body.notes || null;

    const money = body.amount !== undefined || body.currency !== undefined || body.rate !== undefined || body.split !== undefined;
    if (current.kind === "settlement") {
      if (body.amount !== undefined) {
        props.amount = body.amount;
        props.ledgerAmount = body.amount;
        const to = current.shares[0]?.personId ?? "";
        props.shares = JSON.stringify([{ personId: to, cents: body.amount }]);
        props.split = JSON.stringify({ mode: "exact", amounts: [{ personId: to, amount: body.amount }] });
      }
    } else if (money) {
      const currency = body.currency ?? current.currency;
      // Without a new split, the stored one is applied to the new amount (exact amounts must be sent again).
      const split = body.split ?? (current.split && current.split.mode !== "exact" ? current.split : null);
      if (!split) throw badRequest("Send the split again with exact amounts that match the new total");
      const rate = body.rate ?? (currency === current.currency ? current.rate : undefined);
      const rates = !rate && currency !== settings.currency ? await ctx.fx.current() : undefined;
      const fields = expenseFields({ amount: body.amount ?? current.amount, currency, split, ...(rate ? { rate } : {}) }, settings.currency, ids, rates);
      Object.assign(props, {
        amount: body.amount ?? current.amount,
        currency,
        rate: fields.rate,
        ledgerAmount: fields.ledgerAmount,
        splitMode: fields.splitMode,
        split: JSON.stringify(split),
        shares: JSON.stringify(fields.shares),
      });
    }
    const updated = await repos.expenses.update(id, body.version, props);
    if (!updated) throw staleExpense();
    ctx.notify(tripId, { kind: "expenses" }, user.id);
    return updated;
  });

  app.delete("/expenses/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const tripId = await expenseGuard(user, id);
    await repos.expenses.remove(id);
    ctx.notify(tripId, { kind: "expenses" }, user.id);
    reply.status(204);
  });

  /** Record a payment back between two people (from "Settle up", or by hand). */
  app.post("/trips/:id/settlements", { config: { demoMessage: "The demo can't record payments" } }, async (req, reply): Promise<ExpenseView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    const body = ctx.parse(settlementBody, req.body);
    if (body.from === body.to) throw badRequest("Pick two different people");
    const { people, settings, ids } = await peopleOf(id);
    if (!ids.has(body.from) || !ids.has(body.to)) throw badRequest("Both people have to be on this trip's ledger");
    const name = (pid: string) => people.find((p) => p.id === pid)?.name ?? "Someone";
    const now = nowIso();
    const created = await repos.expenses.create(id, {
      id: newId("ex"),
      kind: "settlement",
      title: `${name(body.from)} paid ${name(body.to)} back`,
      amount: body.amount,
      currency: settings.currency,
      rate: 1,
      ledgerAmount: body.amount,
      paidBy: body.from,
      date: body.date ?? now.slice(0, 10),
      category: "other",
      splitMode: "exact",
      split: JSON.stringify({ mode: "exact", amounts: [{ personId: body.to, amount: body.amount }] }),
      shares: JSON.stringify([{ personId: body.to, cents: body.amount }]),
      notes: null,
      source: null,
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
      version: 0,
    });
    if (!created) throw notFound("Trip");
    ctx.notify(id, { kind: "expenses" }, user.id);
    reply.status(201);
    return created;
  });

  /** Change the ledger currency; only before anything is recorded, since every share is stored in it. */
  app.put("/trips/:id/ledger", async (req): Promise<LedgerView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    const { currency } = ctx.parse(ledgerSettingsBody, req.body);
    const { settings } = await peopleOf(id);
    if (currency !== settings.currency && (await repos.expenses.list(id)).length > 0) {
      throw badRequest("The currency can only change before any expense is recorded");
    }
    await repos.expenses.saveSettings(id, { ...settings, currency });
    ctx.notify(id, { kind: "expenses" }, user.id);
    return ledger(id, true);
  });

  /** Add a traveller who hasn't joined Gadaboo yet, so expenses can include them now. */
  app.post("/trips/:id/ledger/guests", async (req, reply): Promise<LedgerPerson> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    const { name } = ctx.parse(guestBody, req.body);
    const { settings } = await peopleOf(id);
    if (settings.guests.length >= 20) throw badRequest("A trip can have up to 20 guests");
    const guest: LedgerPerson = { id: newId("gu"), name, kind: "guest" };
    await repos.expenses.saveSettings(id, { ...settings, guests: [...settings.guests, guest] });
    ctx.notify(id, { kind: "expenses" }, user.id);
    reply.status(201);
    return guest;
  });

  app.delete("/trips/:id/ledger/guests/:guestId", async (req, reply) => {
    const user = ctx.user(req);
    const { id, guestId } = ctx.parse(guestParams, req.params);
    await guards.trip(user, id, "editor");
    const { settings } = await peopleOf(id);
    if (!settings.guests.some((g) => g.id === guestId)) throw notFound("Guest");
    const used = (await repos.expenses.list(id)).some((e) => e.paidBy === guestId || e.shares.some((s) => s.personId === guestId));
    if (used) throw badRequest("This guest is in some expenses. Merge them into a member, or change those expenses first.");
    await repos.expenses.saveSettings(id, { ...settings, guests: settings.guests.filter((g) => g.id !== guestId) });
    ctx.notify(id, { kind: "expenses" }, user.id);
    reply.status(204);
  });

  /** A guest joined: move everything they paid and owe onto their account, and drop the guest. */
  app.post("/trips/:id/ledger/merge", async (req): Promise<LedgerView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    const { guestId, userId } = ctx.parse(mergeGuestBody, req.body);
    const { people, settings } = await peopleOf(id);
    if (!settings.guests.some((g) => g.id === guestId)) throw notFound("Guest");
    if (!people.some((p) => p.id === userId && p.kind === "member")) throw badRequest("Pick a member of the trip");
    await movePersonInLedger(repos, id, guestId, userId);
    await repos.expenses.saveSettings(id, { ...settings, guests: settings.guests.filter((g) => g.id !== guestId) });
    ctx.notify(id, { kind: "expenses" }, user.id);
    return ledger(id, true);
  });
}

