import type { ExpenseBody, ExpenseView, LedgerPerson, LedgerView, SplitBody } from "@gadaboo/contracts";
import {
  balances,
  convertMinor,
  defaultRate,
  EXPENSE_CATEGORIES,
  settleUp,
  splitByWeights,
  splitEqual,
  splitExact,
  type ExpenseCategory,
  type Share,
} from "@gadaboo/rules";
import { badRequest } from "../errors";
import { rateBetween, type FxRates } from "./fx/rates";

/** Ledger-currency shares for a split, checked against the people on the trip's ledger. */
export function computeShares(split: SplitBody, input: { amount: number; currency: string; rate: number; ledgerCurrency: string; ledgerAmount: number }, people: Set<string>): Share[] {
  const check = (ids: string[]) => {
    for (const id of ids) if (!people.has(id)) throw badRequest("Someone in the split isn't on this trip's ledger");
    if (new Set(ids).size !== ids.length) throw badRequest("Each person can only be in the split once");
  };
  try {
    if (split.mode === "equal") {
      check(split.people);
      return splitEqual(input.ledgerAmount, split.people);
    }
    if (split.mode === "shares") {
      check(split.weights.map((w) => w.personId));
      return splitByWeights(input.ledgerAmount, split.weights);
    }
    check(split.amounts.map((a) => a.personId));
    const sum = split.amounts.reduce((s, a) => s + a.amount, 0);
    if (sum !== input.amount) throw badRequest("The amounts don't add up to the total");
    return splitExact(
      input.ledgerAmount,
      split.amounts.map((a) => ({ personId: a.personId, cents: convertMinor(a.amount, input.currency, input.ledgerCurrency, input.rate) })),
    );
  } catch (error) {
    if (error instanceof Error && !("status" in error)) throw badRequest(error.message);
    throw error;
  }
}

/** The rate to store: the one given, else the day's rate (Bank of Canada) or the rough table; 1 for the ledger currency itself. */
export function resolveRate(currency: string, ledgerCurrency: string, rate?: number, rates?: FxRates): number {
  if (currency === ledgerCurrency) return 1;
  if (rate) return rate;
  const fallback = (rates ? rateBetween(rates, currency, ledgerCurrency) : null) ?? defaultRate(currency, ledgerCurrency);
  if (!fallback) throw badRequest(`Enter the rate from ${currency} to ${ledgerCurrency}`);
  return fallback;
}

export function expenseFields(
  body: Required<Pick<ExpenseBody, "amount" | "currency" | "split">> & { rate?: number },
  ledgerCurrency: string,
  people: Set<string>,
  rates?: FxRates,
) {
  const rate = resolveRate(body.currency, ledgerCurrency, body.rate, rates);
  const ledgerAmount = convertMinor(body.amount, body.currency, ledgerCurrency, rate);
  if (ledgerAmount <= 0) throw badRequest("That amount is too small to record");
  const shares = computeShares(body.split, { amount: body.amount, currency: body.currency, rate, ledgerCurrency, ledgerAmount }, people);
  return { rate, ledgerAmount, shares, splitMode: body.split.mode };
}

/** Balances, the payments that settle up, and spending totals, from the stored expenses. */
export function buildLedger(tripId: string, currency: string, people: LedgerPerson[], expenses: ExpenseView[], canEdit: boolean): LedgerView {
  const entries = expenses.map((e) => ({ paidBy: e.paidBy, amount: e.ledgerAmount, shares: e.shares }));
  const list = balances(entries, people.map((p) => p.id));
  const spending = expenses.filter((e) => e.kind === "expense");
  const byCategory = new Map<ExpenseCategory, number>();
  const byPerson = new Map<string, number>();
  for (const e of spending) {
    byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + e.ledgerAmount);
    for (const s of e.shares) byPerson.set(s.personId, (byPerson.get(s.personId) ?? 0) + s.cents);
  }
  // Someone removed from the trip still shows up if they are in an expense.
  const known = new Set(people.map((p) => p.id));
  const extra = list.filter((b) => !known.has(b.personId)).map((b) => ({ id: b.personId, name: "Former member", kind: "member" as const }));
  return {
    tripId,
    currency,
    people: [...people, ...extra],
    expenses,
    balances: list,
    settleUp: settleUp(list),
    totals: {
      spent: spending.reduce((s, e) => s + e.ledgerAmount, 0),
      byCategory: EXPENSE_CATEGORIES.filter((c) => byCategory.has(c)).map((category) => ({ category, amount: byCategory.get(category)! })),
      byPerson: [...byPerson].map(([personId, amount]) => ({ personId, amount })).sort((a, b) => b.amount - a.amount),
    },
    canEdit,
  };
}

const csvCell = (v: string | number) => {
  // Text that a spreadsheet would run as a formula (=, +, -, @, tab, carriage return) is prefixed with a quote.
  const raw = String(v);
  const s = typeof v === "string" && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** A spreadsheet of every expense with each person's share as a column. */
export function ledgerCsv(view: LedgerView, minor: (amount: number, currency: string) => string): string {
  const name = new Map(view.people.map((p) => [p.id, p.name]));
  const header = ["Date", "Type", "Title", "Category", "Amount", "Currency", "Rate", `Amount (${view.currency})`, "Paid by", ...view.people.map((p) => `${p.name} owes`)];
  const rows = [...view.expenses].reverse().map((e) => {
    const share = new Map(e.shares.map((s) => [s.personId, s.cents]));
    return [
      e.date,
      e.kind === "settlement" ? "Payment" : "Expense",
      e.title,
      e.category,
      minor(e.amount, e.currency),
      e.currency,
      e.rate,
      minor(e.ledgerAmount, view.currency),
      name.get(e.paidBy) ?? e.paidBy,
      ...view.people.map((p) => (share.has(p.id) ? minor(share.get(p.id)!, view.currency) : "")),
    ];
  });
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}
