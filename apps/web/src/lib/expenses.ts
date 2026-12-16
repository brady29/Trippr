"use client";

import type { BookingItem, ExpenseBody, ExpensePatchBody, ExpenseView, FxRatesView, LedgerPerson, LedgerView, SettlementBody, SplitBody } from "@gadaboo/contracts";
import {
  convertMinor,
  decimalsOf,
  defaultRate,
  formatMoney,
  parseMoney,
  splitByWeights,
  splitEqual,
  type ExpenseCategory,
  type Share,
} from "@gadaboo/rules";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { enqueue, isNetworkError } from "./outbox";

export const ledgerKey = (tripId: string) => ["expenses", tripId] as const;

/** The day's exchange rates (Bank of Canada, or the built-in table): what the form's rate starts at. */
export function useFxRates() {
  const ready = useAuth().status === "signedIn";
  return useQuery({ queryKey: ["fx"], queryFn: () => api<FxRatesView>("/fx"), enabled: ready, staleTime: 60 * 60 * 1000 });
}

/** How many `to` one `from` buys at the day's rates, else the rough table. */
export function startingRate(from: string, to: string, rates?: Pick<FxRatesView, "cadPer"> | null): number | null {
  if (from === to) return 1;
  const a = rates?.cadPer[from];
  const b = rates?.cadPer[to];
  return a && b ? a / b : defaultRate(from, to);
}

export function useLedger(tripId: string) {
  const ready = useAuth().status === "signedIn";
  return useQuery({ queryKey: ledgerKey(tripId), queryFn: () => api<LedgerView>(`/trips/${tripId}/expenses`), enabled: ready && Boolean(tripId) });
}

/** Every ledger write refetches the ledger: balances depend on all of it. */
export function useLedgerWrite(tripId: string) {
  const qc = useQueryClient();
  const userId = useAuth().me?.id;
  const done = () => qc.invalidateQueries({ queryKey: ledgerKey(tripId) });
  return {
    /**
     * A new expense. Without a connection it goes to this device's outbox and is sent when the API answers again
     * (the result is then "queued").
     */
    create: useMutation({
      networkMode: "always",
      retry: false,
      mutationFn: async (body: ExpenseBody): Promise<ExpenseView | "queued"> => {
        const path = `/trips/${tripId}/expenses`;
        try {
          return await api<ExpenseView>(path, { method: "POST", body });
        } catch (error) {
          if (!isNetworkError(error) || !userId) throw error;
          // The id lets the API recognise a resend, so a send whose answer was lost isn't saved twice.
          const clientRef = `ob${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
          await enqueue(userId, { tripId, kind: "expense", method: "POST", path, body: { ...body, clientRef }, label: `${body.title}, ${formatMoney(body.amount, body.currency)}` });
          return "queued";
        }
      },
      onSettled: done,
    }),
    update: useMutation({
      mutationFn: ({ id, body }: { id: string; body: ExpensePatchBody }) => api<ExpenseView>(`/expenses/${id}`, { method: "PATCH", body }),
      onSettled: done,
    }),
    remove: useMutation({ mutationFn: (id: string) => api<void>(`/expenses/${id}`, { method: "DELETE" }), onSettled: done }),
    settle: useMutation({ mutationFn: (body: SettlementBody) => api<ExpenseView>(`/trips/${tripId}/settlements`, { method: "POST", body }), onSettled: done }),
    addGuest: useMutation({ mutationFn: (name: string) => api<LedgerPerson>(`/trips/${tripId}/ledger/guests`, { method: "POST", body: { name } }), onSettled: done }),
    removeGuest: useMutation({ mutationFn: (guestId: string) => api<void>(`/trips/${tripId}/ledger/guests/${guestId}`, { method: "DELETE" }), onSettled: done }),
    merge: useMutation({
      mutationFn: (body: { guestId: string; userId: string }) => api<LedgerView>(`/trips/${tripId}/ledger/merge`, { method: "POST", body }),
      onSettled: done,
    }),
    setCurrency: useMutation({ mutationFn: (currency: string) => api<LedgerView>(`/trips/${tripId}/ledger`, { method: "PUT", body: { currency } }), onSettled: done }),
  };
}

/** What the expense form holds while someone types. Amounts are text until they are sent. */
export interface ExpenseDraft {
  title: string;
  amount: string;
  currency: string;
  /** Ledger currency per unit, as typed; empty means the default. */
  rate: string;
  paidBy: string;
  date: string;
  category: ExpenseCategory;
  mode: SplitBody["mode"];
  /** Who is in an equal split. */
  people: string[];
  /** Weights for a shares split, by person. */
  weights: Record<string, string>;
  /** Exact amounts (in the expense's currency), by person. */
  exact: Record<string, string>;
  notes: string;
  /** Set when the expense comes from a booking ("leg:…" or "stay:…"). */
  source?: string;
}

export function newDraft(
  view: Pick<LedgerView, "people" | "currency">,
  me: string | undefined,
  today: string,
  initial: Partial<Pick<ExpenseDraft, "title" | "amount" | "currency" | "category" | "date" | "source" | "notes">> = {},
): ExpenseDraft {
  const everyone = view.people.map((p) => p.id);
  return {
    title: "",
    amount: "",
    currency: view.currency,
    rate: "",
    paidBy: me && everyone.includes(me) ? me : (everyone[0] ?? ""),
    date: today,
    category: "food",
    mode: "equal",
    people: everyone,
    weights: Object.fromEntries(everyone.map((id) => [id, "1"])),
    exact: {},
    notes: "",
    ...initial,
  };
}

const minorText = (amount: number, currency: string) => (amount / 10 ** decimalsOf(currency)).toFixed(decimalsOf(currency));

/** A draft filled from a stored expense, for editing it. */
export function draftFrom(e: ExpenseView, view: Pick<LedgerView, "people" | "currency">): ExpenseDraft {
  const everyone = view.people.map((p) => p.id);
  // A payment back is all to one person: shown as an equal split of one, so changing the amount stays valid.
  const split: SplitBody | null = e.kind === "settlement" ? { mode: "equal", people: e.shares.map((s) => s.personId) } : e.split;
  return {
    title: e.title,
    amount: minorText(e.amount, e.currency),
    currency: e.currency,
    rate: e.currency === view.currency ? "" : String(e.rate),
    paidBy: e.paidBy,
    date: e.date,
    category: e.category,
    mode: split?.mode ?? "equal",
    people: split?.mode === "equal" ? split.people : e.shares.map((s) => s.personId),
    weights: Object.fromEntries(
      everyone.map((id) => [id, split?.mode === "shares" ? String(split.weights.find((w) => w.personId === id)?.weight ?? 0) : "1"]),
    ),
    exact: split?.mode === "exact" ? Object.fromEntries(split.amounts.map((a) => [a.personId, minorText(a.amount, e.currency)])) : {},
    notes: e.notes ?? "",
    ...(e.source ? { source: e.source } : {}),
  };
}

export interface DraftCheck {
  body: ExpenseBody | null;
  /** Ledger-currency shares, for the preview under the form. */
  preview: Share[];
  ledgerAmount: number | null;
  rate: number | null;
  problem: string | null;
}

/** Turn the draft into a request body, or say what is missing. Mirrors the API's own checks. */
export function checkDraft(d: ExpenseDraft, ledgerCurrency: string, rates?: Pick<FxRatesView, "cadPer"> | null): DraftCheck {
  const none = (problem: string, extra: Partial<DraftCheck> = {}): DraftCheck => ({ body: null, preview: [], ledgerAmount: null, rate: null, problem, ...extra });
  if (!d.title.trim()) return none("Give it a short title");
  const amount = parseMoney(d.amount, d.currency);
  if (!amount) return none("Enter the amount");
  const typedRate = d.rate.trim() ? Number(d.rate.replace(/,/g, "")) : null;
  if (typedRate !== null && !(typedRate > 0)) return none("The rate should be a positive number");
  const rate = d.currency === ledgerCurrency ? 1 : (typedRate ?? startingRate(d.currency, ledgerCurrency, rates));
  if (!rate) return none(`Enter the rate from ${d.currency} to ${ledgerCurrency}`);
  const ledgerAmount = convertMinor(amount, d.currency, ledgerCurrency, rate);
  if (ledgerAmount <= 0) return none("That amount is too small to record");
  if (!d.paidBy) return none("Pick who paid");

  let split: SplitBody;
  let preview: Share[];
  try {
    if (d.mode === "equal") {
      if (!d.people.length) return none("Pick who it was for", { ledgerAmount, rate });
      split = { mode: "equal", people: d.people };
      preview = splitEqual(ledgerAmount, d.people);
    } else if (d.mode === "shares") {
      const weights = Object.entries(d.weights)
        .map(([personId, w]) => ({ personId, weight: Math.max(0, Math.floor(Number(w) || 0)) }))
        .filter((w) => w.weight > 0);
      if (!weights.length) return none("Give at least one person a share", { ledgerAmount, rate });
      split = { mode: "shares", weights };
      preview = splitByWeights(ledgerAmount, weights);
    } else {
      const amounts = Object.entries(d.exact)
        .map(([personId, text]) => ({ personId, amount: text.trim() ? (parseMoney(text, d.currency) ?? -1) : 0 }))
        .filter((a) => a.amount !== 0);
      if (amounts.some((a) => a.amount < 0)) return none("One of the amounts isn't a number", { ledgerAmount, rate });
      const sum = amounts.reduce((s, a) => s + a.amount, 0);
      if (sum !== amount) {
        const diff = amount - sum;
        return none(`The amounts add up to ${minorText(sum, d.currency)}; ${minorText(Math.abs(diff), d.currency)} ${diff > 0 ? "left to assign" : "too much"}`, {
          ledgerAmount,
          rate,
        });
      }
      split = { mode: "exact", amounts };
      preview = amounts.map((a) => ({ personId: a.personId, cents: convertMinor(a.amount, d.currency, ledgerCurrency, rate) }));
    }
  } catch (e) {
    return none(e instanceof Error ? e.message : "Check the split", { ledgerAmount, rate });
  }

  return {
    body: {
      title: d.title.trim(),
      amount,
      currency: d.currency,
      ...(d.currency !== ledgerCurrency ? { rate } : {}),
      paidBy: d.paidBy,
      date: d.date,
      category: d.category,
      split,
      ...(d.notes.trim() ? { notes: d.notes.trim() } : {}),
      ...(d.source ? { source: d.source } : {}),
    },
    preview,
    ledgerAmount,
    rate,
    problem: null,
  };
}

/** The expense a booking stands for: "leg:<id>" or "stay:<stop>:<hotel>", so it's only recorded once. */
export const bookingSource = (b: BookingItem) => (b.kind === "leg" ? `leg:${b.id}` : `stay:${b.stopId}:${b.hotelId}`);

const MODE_NAME: Record<string, string> = { flight: "Flight", hsr: "Train", train: "Train", maglev: "Maglev", road: "Bus", boat: "Ferry" };

/**
 * The Expenses page with the form open and filled in from a booking: what it was, the group's price in CAD (the
 * bookings are priced in CAD), the day, and where it came from.
 */
export function bookingExpenseHref(tripId: string, b: BookingItem): string {
  const title =
    b.kind === "leg"
      ? `${MODE_NAME[b.mode] ?? "Ticket"} ${b.from.name} to ${b.to.name}${b.number ? ` (${b.number})` : ""}`
      : `${b.hotelName}, ${b.nights} night${b.nights === 1 ? "" : "s"}`;
  const params = new URLSearchParams({
    add: "1",
    title: title.slice(0, 100),
    category: b.kind === "leg" ? "transport" : "stay",
    date: b.date,
    currency: "CAD",
    source: bookingSource(b),
  });
  if (b.groupCad != null) params.set("amount", (Math.round(b.groupCad * 100) / 100).toFixed(2));
  return `/trips/${tripId}/expenses?${params.toString()}`;
}

/** The form's starting point from the Expenses page's address (see bookingExpenseHref). */
export function initialFromParams(params: URLSearchParams): Parameters<typeof newDraft>[3] | null {
  if (params.get("add") !== "1") return null;
  const category = params.get("category");
  return {
    title: params.get("title") ?? "",
    amount: params.get("amount") ?? "",
    ...(params.get("currency") ? { currency: params.get("currency")! } : {}),
    ...(category && ["food", "stay", "transport", "activities", "shopping", "fees", "other"].includes(category) ? { category: category as ExpenseCategory } : {}),
    ...(params.get("date") ? { date: params.get("date")! } : {}),
    ...(params.get("source") ? { source: params.get("source")! } : {}),
  };
}
