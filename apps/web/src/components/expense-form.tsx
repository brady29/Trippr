"use client";

import type { ExpenseView, LedgerView } from "@gadaboo/contracts";
import { CURRENCIES, EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABEL, formatMoney, shortDate, type ExpenseCategory } from "@gadaboo/rules";
import { useRef, useState } from "react";
import { checkDraft, draftFrom, newDraft, startingRate, useFxRates, type ExpenseDraft } from "@/lib/expenses";
import { useDialogFocus } from "@/lib/focus";
import { Button, Input, Label, Select } from "./ui";
import { useSwipeToClose } from "./motion";

const MODES: { id: ExpenseDraft["mode"]; label: string }[] = [
  { id: "equal", label: "Equally" },
  { id: "shares", label: "By shares" },
  { id: "exact", label: "Exact amounts" },
];

/**
 * Add or change an expense: what, how much (in any currency, with the rate to
 * the ledger currency), who paid, and how it splits, with a live preview of
 * everyone's share.
 */
export function ExpenseForm({
  view,
  me,
  expense,
  initial,
  busy,
  error,
  onSave,
  onDelete,
  onClose,
}: {
  view: LedgerView;
  me: string | undefined;
  /** Editing this expense; a new one otherwise. */
  expense?: ExpenseView;
  /** For a new expense: what to start from (a booking). */
  initial?: Parameters<typeof newDraft>[3];
  busy: boolean;
  error: string | null;
  onSave: (body: NonNullable<ReturnType<typeof checkDraft>["body"]>) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLFormElement>(null);
  const first = useRef<HTMLInputElement>(null);
  useDialogFocus(panel, onClose, first);
  useSwipeToClose(panel, onClose);
  const [d, setD] = useState<ExpenseDraft>(() => (expense ? draftFrom(expense, view) : newDraft(view, me, new Date().toISOString().slice(0, 10), initial)));
  const [tried, setTried] = useState(false);
  const set = <K extends keyof ExpenseDraft>(key: K, value: ExpenseDraft[K]) => setD((x) => ({ ...x, [key]: value }));
  const fx = useFxRates().data;
  const check = checkDraft(d, view.currency, fx);
  const name = (id: string) => view.people.find((p) => p.id === id)?.name ?? "Someone";
  const fallbackRate = startingRate(d.currency, view.currency, fx);
  const fromBank = fx?.source === "boc" && fx.date && fx.cadPer[d.currency] && fx.cadPer[view.currency];
  const settlement = expense?.kind === "settlement";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (check.body) onSave(check.body);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={expense ? "Change expense" : "Add an expense"}>
      <button className="stage-backdrop absolute inset-0 bg-board/40" aria-label="Close" onClick={onClose} type="button" />
      <form ref={panel} tabIndex={-1} onSubmit={submit} className="stage-drawer relative flex h-full w-full max-w-md flex-col bg-paper shadow-2xl focus:outline-none" data-testid="expense-form">
        <div className="bg-board px-4 py-4">
          <div className="font-mono text-[11px] uppercase tracking-[0.25em] text-amber-soft/70">{settlement ? "Payment" : "Expense"}</div>
          <div className="mt-1 text-xl font-semibold text-amber">{expense ? expense.title : "Add an expense"}</div>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div>
            <Label htmlFor="ex-title">What was it?</Label>
            <Input id="ex-title" ref={first} value={d.title} onChange={(e) => set("title", e.target.value)} placeholder="Dinner in Shibuya" maxLength={100} disabled={settlement} />
          </div>
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <div>
              <Label htmlFor="ex-amount">Amount</Label>
              <Input id="ex-amount" inputMode="decimal" value={d.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0.00" />
            </div>
            <div>
              <Label htmlFor="ex-currency">Currency</Label>
              <Select id="ex-currency" value={d.currency} onChange={(e) => setD((x) => ({ ...x, currency: e.target.value, rate: "" }))} disabled={settlement}>
                {Object.entries(CURRENCIES).map(([code, c]) => (
                  <option key={code} value={code} title={c.name}>
                    {code}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          {d.currency !== view.currency ? (
            <div>
              <Label htmlFor="ex-rate">
                {view.currency} per {d.currency}
              </Label>
              <Input id="ex-rate" inputMode="decimal" value={d.rate} onChange={(e) => set("rate", e.target.value)} placeholder={fallbackRate ? String(Number(fallbackRate.toPrecision(4))) : "rate"} />
              <p className="mt-1 text-xs text-ink-soft">
                {d.rate
                  ? "Your rate."
                  : fallbackRate
                    ? fromBank
                      ? `I've filled in the Bank of Canada's rate for ${shortDate(fx!.date!)}. For an exact split, type the rate from your card statement.`
                      : "I've filled in a rough rate. For an exact split, type the rate from your card statement."
                    : "Type the exchange rate."}
                {check.ledgerAmount ? ` That's ${formatMoney(check.ledgerAmount, view.currency)}.` : ""}
              </p>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="ex-paid">Paid by</Label>
              <Select id="ex-paid" className="w-full" value={d.paidBy} onChange={(e) => set("paidBy", e.target.value)} disabled={settlement}>
                {view.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.id === me ? " (you)" : ""}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="ex-date">Date</Label>
              <Input id="ex-date" type="date" value={d.date} onChange={(e) => set("date", e.target.value)} />
            </div>
          </div>
          {!settlement ? (
            <>
              <div>
                <Label htmlFor="ex-category">Category</Label>
                <Select id="ex-category" className="w-full" value={d.category} onChange={(e) => set("category", e.target.value as ExpenseCategory)}>
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {EXPENSE_CATEGORY_LABEL[c]}
                    </option>
                  ))}
                </Select>
              </div>
              <fieldset>
                {/* The same look as the other field labels in the form (it was the one label not in capitals). */}
                <legend className="mb-1.5 text-xs font-medium uppercase tracking-wide text-ink-soft">Split</legend>
                <div className="mb-2 grid grid-cols-3 gap-1 rounded-lg bg-paper-2 p-1" role="radiogroup" aria-label="How to split">
                  {MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={d.mode === m.id}
                      onClick={() => set("mode", m.id)}
                      className={`rounded-md px-2 py-1.5 text-xs font-medium ${d.mode === m.id ? "bg-card shadow-sm" : "text-ink-soft"}`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <ul className="space-y-1.5" data-testid="split-people">
                  {view.people.map((p) => {
                    const share = check.preview.find((s) => s.personId === p.id);
                    return (
                      <li key={p.id} className="flex items-center gap-2 text-sm">
                        {d.mode === "equal" ? (
                          <label className="flex flex-1 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={d.people.includes(p.id)}
                              onChange={(e) => set("people", e.target.checked ? [...d.people, p.id] : d.people.filter((x) => x !== p.id))}
                            />
                            {p.name}
                          </label>
                        ) : (
                          <>
                            <span className="flex-1">{p.name}</span>
                            <Input
                              aria-label={d.mode === "shares" ? `${p.name}'s shares` : `${p.name}'s amount`}
                              className="h-8 w-24 text-right"
                              inputMode={d.mode === "shares" ? "numeric" : "decimal"}
                              value={d.mode === "shares" ? (d.weights[p.id] ?? "0") : (d.exact[p.id] ?? "")}
                              onChange={(e) =>
                                d.mode === "shares" ? set("weights", { ...d.weights, [p.id]: e.target.value }) : set("exact", { ...d.exact, [p.id]: e.target.value })
                              }
                            />
                          </>
                        )}
                        <span className="w-28 text-right font-mono text-xs text-ink-soft">{share ? formatMoney(share.cents, view.currency) : ""}</span>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
              <div>
                <Label htmlFor="ex-notes">Notes</Label>
                <Input id="ex-notes" value={d.notes} onChange={(e) => set("notes", e.target.value)} maxLength={500} placeholder="Optional" />
              </div>
            </>
          ) : (
            <p className="text-sm text-ink-soft">
              {name(expense!.paidBy)} paid {name(expense!.shares[0]?.personId ?? "")} back.
            </p>
          )}
          {(tried || d.amount) && check.problem ? (
            <p className="text-sm text-warn" role="status" data-testid="expense-problem">
              {check.problem}
            </p>
          ) : null}
          {error ? (
            <p className="text-sm text-err" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2 border-t border-line p-4">
          <Button variant="primary" type="submit" disabled={busy} data-testid="save-expense">
            {busy ? "Saving…" : "Save"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <span className="flex-1" />
          {onDelete ? (
            <Button variant="danger" onClick={onDelete} disabled={busy}>
              Delete
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
