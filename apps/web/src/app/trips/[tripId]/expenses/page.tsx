"use client";

import type { ExpenseView, LedgerView } from "@gadaboo/contracts";
import { CURRENCIES, EXPENSE_CATEGORY_LABEL, dayDate, formatMoney } from "@gadaboo/rules";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { ExpenseForm } from "@/components/expense-form";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Button, ErrorNote, Input, Select, Spinner } from "@/components/ui";
import { download } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { initialFromParams, useLedger, useLedgerWrite } from "@/lib/expenses";
import { discard, useOutbox } from "@/lib/outbox";
import { useTrip } from "@/lib/queries";

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

function Section({ title, note, children, testId }: { title: string; note?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="ticket p-4 sm:p-5" aria-label={title} data-testid={testId}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {note ? <span className="text-xs text-ink-soft">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Balances({ view, me }: { view: LedgerView; me: string | undefined }) {
  const name = new Map(view.people.map((p) => [p.id, p.name]));
  const rows = [...view.balances].sort((a, b) => b.net - a.net);
  const widest = Math.max(1, ...rows.map((b) => Math.abs(b.net)));
  return (
    <ul className="space-y-2" data-testid="balances">
      {rows.map((b) => (
        <li key={b.personId} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-sm" data-testid="balance" data-person={b.personId}>
          <span className="truncate font-medium">
            {name.get(b.personId) ?? "Someone"}
            {b.personId === me ? <span className="text-ink-faint"> (you)</span> : null}
          </span>
          <span className="relative h-2 rounded-full bg-paper-2" aria-hidden>
            <span
              className={`absolute top-0 h-2 rounded-full ${b.net >= 0 ? "left-1/2 bg-ok" : "right-1/2 bg-err"}`}
              style={{ width: `${(Math.abs(b.net) / widest) * 50}%` }}
            />
          </span>
          <span className={`text-right font-mono text-xs ${b.net > 0 ? "text-ok" : b.net < 0 ? "text-err" : "text-ink-soft"}`}>
            {b.net > 0 ? `is owed ${formatMoney(b.net, view.currency)}` : b.net < 0 ? `owes ${formatMoney(-b.net, view.currency)}` : "square"}
          </span>
        </li>
      ))}
    </ul>
  );
}

function SettleUp({ view, me, onSettle, busy }: { view: LedgerView; me: string | undefined; onSettle: (t: LedgerView["settleUp"][number]) => void; busy: boolean }) {
  const name = new Map(view.people.map((p) => [p.id, p.name]));
  if (!view.settleUp.length) return <p className="text-sm text-ink-soft">Everyone is square.</p>;
  return (
    <ul className="space-y-2" data-testid="settle-up">
      {view.settleUp.map((t) => (
        <li key={`${t.from}-${t.to}`} className="flex flex-wrap items-center gap-2 rounded-xl bg-paper p-3 text-sm" data-testid="transfer">
          <span>
            <strong>{t.from === me ? "You" : name.get(t.from)}</strong> {t.from === me ? "pay" : "pays"} <strong>{t.to === me ? "you" : name.get(t.to)}</strong>
          </span>
          <span className="font-mono font-semibold">{formatMoney(t.cents, view.currency)}</span>
          {view.canEdit ? (
            <Button size="sm" className="ml-auto" onClick={() => onSettle(t)} disabled={busy} data-testid="mark-paid">
              Mark as paid
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function ExpenseRow({ e, view, me, onOpen }: { e: ExpenseView; view: LedgerView; me: string | undefined; onOpen?: () => void }) {
  const name = new Map(view.people.map((p) => [p.id, p.name]));
  const mine = e.shares.find((s) => s.personId === me)?.cents;
  const body = (
    <>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{e.title}</div>
        <div className="text-xs text-ink-soft">
          {e.kind === "settlement" ? "Payment" : EXPENSE_CATEGORY_LABEL[e.category]} · paid by {e.paidBy === me ? "you" : (name.get(e.paidBy) ?? "someone")}
          {e.kind === "expense" ? ` · for ${e.shares.length === view.people.length ? "everyone" : e.shares.map((s) => name.get(s.personId) ?? "someone").join(", ")}` : ""}
        </div>
      </div>
      <div className="text-right">
        <div className="font-mono text-sm font-semibold">{formatMoney(e.amount, e.currency)}</div>
        <div className="font-mono text-[11px] text-ink-soft">
          {e.currency !== view.currency ? `${formatMoney(e.ledgerAmount, view.currency)}` : ""}
          {e.kind === "expense" && mine != null ? `${e.currency !== view.currency ? " · " : ""}your share ${formatMoney(mine, view.currency, { code: false })}` : ""}
        </div>
      </div>
    </>
  );
  return (
    <li data-testid="expense" data-kind={e.kind}>
      {onOpen ? (
        <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-paper-2">
          {body}
        </button>
      ) : (
        <div className="flex items-center gap-3 px-2 py-2">{body}</div>
      )}
    </li>
  );
}

function People({ view, write }: { view: LedgerView; write: ReturnType<typeof useLedgerWrite> }) {
  const toast = useToast();
  const [guest, setGuest] = useState("");
  const [merge, setMerge] = useState<Record<string, string>>({});
  const members = view.people.filter((p) => p.kind === "member");
  return (
    <div className="space-y-3 text-sm">
      <p className="text-ink-soft">
        Everyone who has joined the trip is already on the ledger. Add anyone who hasn&apos;t joined yet as a guest, then merge them into their account once they join.
      </p>
      {view.people
        .filter((p) => p.kind === "guest")
        .map((g) => (
          <div key={g.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-paper p-2" data-testid="guest">
            <span className="font-medium">{g.name}</span>
            <span className="text-xs text-ink-faint">guest</span>
            {view.canEdit ? (
              <>
                <Select
                  aria-label={`Merge ${g.name} into`}
                  className="ml-auto h-8 text-xs"
                  value={merge[g.id] ?? ""}
                  onChange={(e) => setMerge((m) => ({ ...m, [g.id]: e.target.value }))}
                >
                  <option value="">Joined as…</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
                <Button
                  size="sm"
                  disabled={!merge[g.id] || write.merge.isPending}
                  onClick={() =>
                    write.merge.mutate({ guestId: g.id, userId: merge[g.id]! }, { onSuccess: () => toast(`${g.name}'s expenses moved to their account`, "ok"), onError: (e) => toast(errorText(e), "error") })
                  }
                >
                  Merge
                </Button>
                <Button size="sm" variant="ghost" onClick={() => write.removeGuest.mutate(g.id, { onError: (e) => toast(errorText(e), "error") })}>
                  Remove
                </Button>
              </>
            ) : null}
          </div>
        ))}
      {view.canEdit ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!guest.trim()) return;
            write.addGuest.mutate(guest.trim(), { onSuccess: () => setGuest(""), onError: (err) => toast(errorText(err), "error") });
          }}
        >
          <Input aria-label="Guest's name" value={guest} onChange={(e) => setGuest(e.target.value)} placeholder="A traveller's name" maxLength={60} className="h-8" />
          <Button size="sm" type="submit" disabled={!guest.trim() || write.addGuest.isPending}>
            Add guest
          </Button>
        </form>
      ) : null}
      {view.canEdit && view.expenses.length === 0 ? (
        <label className="flex items-center gap-2 text-xs text-ink-soft">
          Ledger currency
          <Select
            className="h-8 text-xs"
            value={view.currency}
            onChange={(e) => write.setCurrency.mutate(e.target.value, { onError: (err) => toast(errorText(err), "error") })}
            data-testid="ledger-currency"
          >
            {Object.keys(CURRENCIES).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
          (you can change it until the first expense is added)
        </label>
      ) : null}
    </div>
  );
}

function Expenses({ tripId }: { tripId: string }) {
  const { me } = useAuth();
  const toast = useToast();
  const trip = useTrip(tripId);
  const q = useLedger(tripId);
  const write = useLedgerWrite(tripId);
  const view = q.data;
  const [editing, setEditing] = useState<ExpenseView | "new" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // Opened from a booking ("Record as expense"): the form starts filled in; the address is cleaned up after.
  const params = useSearchParams();
  const router = useRouter();
  const [initial, setInitial] = useState<ReturnType<typeof initialFromParams>>(null);
  useEffect(() => {
    const fromBooking = initialFromParams(new URLSearchParams(params.toString()));
    if (!fromBooking || !view?.canEdit) return;
    setInitial(fromBooking);
    setEditing("new");
    router.replace(`/trips/${tripId}/expenses`);
  }, [params, view?.canEdit, router, tripId]);
  const waiting = useOutbox(me?.id, tripId);
  const myBalance = view?.balances.find((b) => b.personId === me?.id)?.net ?? 0;

  const byDate = useMemo(() => {
    const groups = new Map<string, ExpenseView[]>();
    for (const e of view?.expenses ?? []) groups.set(e.date, [...(groups.get(e.date) ?? []), e]);
    return [...groups];
  }, [view?.expenses]);

  const close = () => {
    setEditing(null);
    setFormError(null);
    setInitial(null);
  };
  const saving = write.create.isPending || write.update.isPending || write.remove.isPending;

  return (
    <>
      <BoardHeader
        eyebrow={`${trip.data?.trip.name ?? "Trip"} · money`}
        title="Expenses"
        doc={["Expenses", trip.data?.trip.name]}
        width="max-w-5xl"
        meta={
          view ? (
            <>
              <BoardStat label="Spent" value={formatMoney(view.totals.spent, view.currency)} />
              <BoardStat label="You" value={myBalance > 0 ? `+${formatMoney(myBalance, view.currency, { code: false })}` : myBalance < 0 ? `-${formatMoney(-myBalance, view.currency, { code: false })}` : "square"} />
            </>
          ) : null
        }
        actions={
          view ? (
            <>
              <Button size="sm" variant="board" onClick={() => void download(`/trips/${tripId}/expenses.csv`, "gadaboo-expenses.csv").catch((e) => toast(errorText(e), "error"))}>
                Spreadsheet
              </Button>
              {view.canEdit ? (
                <Button size="sm" variant="primary" onClick={() => setEditing("new")} data-testid="add-expense">
                  Add an expense
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6">
        {q.isPending ? <Spinner /> : null}
        {q.error ? <ErrorNote error={q.error} /> : null}
        {view ? (
          <>
            <div className="grid gap-5 md:grid-cols-2">
              <Section title="Balances" note={`in ${view.currency}`} testId="balances-section">
                <Balances view={view} me={me?.id} />
              </Section>
              <Section title="Settle up" note={view.settleUp.length ? `${view.settleUp.length} payment${view.settleUp.length === 1 ? "" : "s"}` : undefined}>
                <SettleUp
                  view={view}
                  me={me?.id}
                  busy={write.settle.isPending}
                  onSettle={(t) =>
                    write.settle.mutate(
                      { from: t.from, to: t.to, amount: t.cents },
                      { onSuccess: () => toast("Payment recorded", "ok"), onError: (e) => toast(errorText(e), "error") },
                    )
                  }
                />
              </Section>
            </div>

            {view.totals.byCategory.length ? (
              <Section title="Where it went" note={formatMoney(view.totals.spent, view.currency)}>
                <ul className="space-y-1.5" data-testid="spend-by-category">
                  {view.totals.byCategory.map((c) => (
                    <li key={c.category} className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-3 text-sm">
                      <span>{EXPENSE_CATEGORY_LABEL[c.category]}</span>
                      <span className="h-2 rounded-full bg-paper-2" aria-hidden>
                        <span className="block h-2 rounded-full bg-accent" style={{ width: `${(c.amount / Math.max(1, view.totals.spent)) * 100}%` }} />
                      </span>
                      <span className="font-mono text-xs">{formatMoney(c.amount, view.currency, { code: false })}</span>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            {waiting.length ? (
              <Section title="Waiting to be sent" note="Recorded offline on this device" testId="outbox">
                <ul className="divide-y divide-line">
                  {waiting.map((w) => (
                    <li key={w.id} className="flex items-center gap-3 py-2 text-sm" data-testid="outbox-item">
                      <span className="flex-1">{w.label}</span>
                      <span className="text-xs text-ink-faint">{new Date(w.at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" })}</span>
                      <Button size="sm" variant="ghost" onClick={() => me && void discard(me.id, w.id)}>
                        Discard
                      </Button>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-ink-soft">I&apos;ll send these as soon as I can connect again. They count in the balances after that.</p>
              </Section>
            ) : null}

            <Section title="Everything recorded" note={view.expenses.length ? `${view.expenses.length} item${view.expenses.length === 1 ? "" : "s"}` : undefined}>
              {view.expenses.length === 0 ? (
                <p className="text-sm text-ink-soft">
                  Nothing yet. Add anything someone paid for the group, like a dinner, a hotel or train tickets, and I&apos;ll work out who owes whom, in any currency.
                </p>
              ) : (
                <div className="space-y-4">
                  {byDate.map(([date, list]) => (
                    <div key={date}>
                      <div className="mb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">{dayDate(date)}</div>
                      <ul className="divide-y divide-line">
                        {list.map((e) => (
                          <ExpenseRow key={e.id} e={e} view={view} me={me?.id} onOpen={view.canEdit ? () => setEditing(e) : undefined} />
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            <Section title="Who's on the ledger">
              <People view={view} write={write} />
            </Section>
          </>
        ) : null}
      </main>
      {view && editing ? (
        <ExpenseForm
          view={view}
          me={me?.id}
          expense={editing === "new" ? undefined : editing}
          initial={editing === "new" ? (initial ?? undefined) : undefined}
          busy={saving}
          error={formError}
          onClose={close}
          onDelete={
            editing === "new"
              ? undefined
              : () => write.remove.mutate(editing.id, { onSuccess: () => (close(), toast("Deleted", "ok")), onError: (e) => setFormError(errorText(e)) })
          }
          onSave={(body) => {
            setFormError(null);
            if (editing === "new") {
              write.create.mutate(body, {
                onSuccess: (r) => (close(), toast(r === "queued" ? "Saved on this device. I'll send it when you're back online." : "Expense added", "ok")),
                onError: (e) => setFormError(errorText(e)),
              });
            } else {
              const patch =
                editing.kind === "settlement" ? { amount: body.amount, date: body.date, version: editing.version } : { ...body, notes: body.notes ?? "", version: editing.version };
              write.update.mutate({ id: editing.id, body: patch }, { onSuccess: () => (close(), toast("Saved", "ok")), onError: (e) => setFormError(errorText(e)) });
            }
          }}
        />
      ) : null}
    </>
  );
}

export default function ExpensesPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <Expenses tripId={tripId} />
      </Suspense>
    </RequireAuth>
  );
}
