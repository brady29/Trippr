import {
  expenseBody,
  expensePatchBody,
  guestBody,
  hasRole,
  ledgerSettingsBody,
  mergeGuestBody,
  settlementBody,
  type ExpenseBody,
  type ExpensePatchBody,
  type ExpenseView,
  type LedgerPerson,
  type LedgerView,
  type SettlementBody,
  type SplitBody,
} from "@trippr/contracts";
import type { z } from "zod";
import { AppError, badRequest, forbidden, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import { parse } from "../../parse";
import type { ExpenseProps } from "../../repositories/expenses";
import { buildLedger, expenseFields } from "../ledger";
import { refuseDemo, type Actor, type OpsDeps } from "./shared";

/** Add up entries for the same person. */
function mergeBy(list: { personId: string; n: number }[]) {
  const map = new Map<string, number>();
  for (const x of list) map.set(x.personId, (map.get(x.personId) ?? 0) + x.n);
  return [...map].map(([personId, n]) => ({ personId, n }));
}

const staleExpense = (currentVersion?: number) =>
  new AppError(409, "version_conflict", "Someone changed this expense since you opened it. Look again and retry.", { currentVersion });

/**
 * Shared expenses: who paid for what, everyone's balance, and the payments that settle the group up. Any member
 * can look; editors record and change.
 */
export function expenseOps({ repos, guards, fx, notify }: OpsDeps) {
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

  /** The trip an expense belongs to, for an editor of it. */
  async function editing(actor: Actor, expenseId: string): Promise<string> {
    const row = await repos.expenses.role(expenseId, actor.id);
    if (!row || !row.role) throw notFound("Expense");
    if (!hasRole(row.role, "editor")) throw forbidden("This needs the editor role on the trip");
    return row.tripId;
  }

  return {
    /** Everything recorded, everyone's balance and how to settle up; `canEdit` says whether the actor may record. */
    async ledger(actor: Actor, tripId: string): Promise<LedgerView> {
      const { role } = await guards.trip(actor, tripId, "viewer");
      return ledger(tripId, hasRole(role, "editor") && !actor.isDemo);
    },

    /** Records an expense. `created` is false when a device resent one it had already saved. */
    async create(actor: Actor, tripId: string, input: ExpenseBody): Promise<{ expense: ExpenseView; created: boolean }> {
      refuseDemo(actor);
      await guards.trip(actor, tripId, "editor");
      const body = parse(expenseBody, input);
      // A device resending an expense it queued offline (its first try may have arrived): answer with the saved one.
      if (body.clientRef) {
        const already = await repos.expenses.byClientRef(tripId, body.clientRef);
        if (already) return { expense: already, created: false };
      }
      const { settings, ids } = await peopleOf(tripId);
      if (!ids.has(body.paidBy)) throw badRequest("Whoever paid has to be on this trip's ledger");
      const rates = body.currency !== settings.currency && !body.rate ? await fx.current() : undefined;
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
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
        version: 0,
      };
      const created = await repos.expenses.create(tripId, props);
      if (!created) throw notFound("Trip");
      notify(tripId, { kind: "expenses" }, actor.id);
      return { expense: created, created: true };
    },

    async patch(actor: Actor, expenseId: string, input: ExpensePatchBody): Promise<ExpenseView> {
      refuseDemo(actor);
      const tripId = await editing(actor, expenseId);
      const body = parse(expensePatchBody, input);
      const found = await repos.expenses.get(expenseId);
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
        const rates = !rate && currency !== settings.currency ? await fx.current() : undefined;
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
      const updated = await repos.expenses.update(expenseId, body.version, props);
      if (!updated) throw staleExpense();
      notify(tripId, { kind: "expenses" }, actor.id);
      return updated;
    },

    async remove(actor: Actor, expenseId: string): Promise<void> {
      refuseDemo(actor);
      const tripId = await editing(actor, expenseId);
      await repos.expenses.remove(expenseId);
      notify(tripId, { kind: "expenses" }, actor.id);
    },

    /** Record a payment back between two people (from "Settle up", or by hand). */
    async settle(actor: Actor, tripId: string, input: z.input<typeof settlementBody>): Promise<ExpenseView> {
      refuseDemo(actor);
      await guards.trip(actor, tripId, "editor");
      const body: SettlementBody = parse(settlementBody, input);
      if (body.from === body.to) throw badRequest("Pick two different people");
      const { people, settings, ids } = await peopleOf(tripId);
      if (!ids.has(body.from) || !ids.has(body.to)) throw badRequest("Both people have to be on this trip's ledger");
      const name = (pid: string) => people.find((p) => p.id === pid)?.name ?? "Someone";
      const now = nowIso();
      const created = await repos.expenses.create(tripId, {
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
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
        version: 0,
      });
      if (!created) throw notFound("Trip");
      notify(tripId, { kind: "expenses" }, actor.id);
      return created;
    },

    /** Change the ledger currency; only before anything is recorded, since every share is stored in it. */
    async setCurrency(actor: Actor, tripId: string, input: z.input<typeof ledgerSettingsBody>): Promise<LedgerView> {
      refuseDemo(actor);
      await guards.trip(actor, tripId, "editor");
      const { currency } = parse(ledgerSettingsBody, input);
      const { settings } = await peopleOf(tripId);
      if (currency !== settings.currency && (await repos.expenses.list(tripId)).length > 0) {
        throw badRequest("The currency can only change before any expense is recorded");
      }
      await repos.expenses.saveSettings(tripId, { ...settings, currency });
      notify(tripId, { kind: "expenses" }, actor.id);
      return ledger(tripId, true);
    },

    /** Add a traveller who hasn't joined Trippr yet, so expenses can include them now. */
    async addGuest(actor: Actor, tripId: string, input: z.input<typeof guestBody>): Promise<LedgerPerson> {
      refuseDemo(actor);
      await guards.trip(actor, tripId, "editor");
      const { name } = parse(guestBody, input);
      const { settings } = await peopleOf(tripId);
      if (settings.guests.length >= 20) throw badRequest("A trip can have up to 20 guests");
      const guest: LedgerPerson = { id: newId("gu"), name, kind: "guest" };
      await repos.expenses.saveSettings(tripId, { ...settings, guests: [...settings.guests, guest] });
      notify(tripId, { kind: "expenses" }, actor.id);
      return guest;
    },

    async removeGuest(actor: Actor, tripId: string, guestId: string): Promise<void> {
      refuseDemo(actor);
      await guards.trip(actor, tripId, "editor");
      const { settings } = await peopleOf(tripId);
      if (!settings.guests.some((g) => g.id === guestId)) throw notFound("Guest");
      const used = (await repos.expenses.list(tripId)).some((e) => e.paidBy === guestId || e.shares.some((s) => s.personId === guestId));
      if (used) throw badRequest("This guest is in some expenses. Merge them into a member, or change those expenses first.");
      await repos.expenses.saveSettings(tripId, { ...settings, guests: settings.guests.filter((g) => g.id !== guestId) });
      notify(tripId, { kind: "expenses" }, actor.id);
    },

    /** A guest joined: move everything they paid and owe onto their account, and drop the guest. */
    async mergeGuest(actor: Actor, tripId: string, input: z.input<typeof mergeGuestBody>): Promise<LedgerView> {
      refuseDemo(actor);
      await guards.trip(actor, tripId, "editor");
      const { guestId, userId } = parse(mergeGuestBody, input);
      const { people, settings } = await peopleOf(tripId);
      if (!settings.guests.some((g) => g.id === guestId)) throw notFound("Guest");
      if (!people.some((p) => p.id === userId && p.kind === "member")) throw badRequest("Pick a member of the trip");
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
      }
      await repos.expenses.saveSettings(tripId, { ...settings, guests: settings.guests.filter((g) => g.id !== guestId) });
      notify(tripId, { kind: "expenses" }, actor.id);
      return ledger(tripId, true);
    },
  };
}

export type ExpenseOps = ReturnType<typeof expenseOps>;
