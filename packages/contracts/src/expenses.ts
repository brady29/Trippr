import { CURRENCIES, EXPENSE_CATEGORIES, type Balance, type ExpenseCategory, type Share, type SplitMode, type Transfer } from "@gadaboo/rules";
import { z } from "zod";
import { isoDate } from "./schemas";

export const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .refine((c) => c in CURRENCIES, { message: "Pick one of the listed currencies" });

const personId = z.string().min(1).max(64);
const cents = z.number().int().positive().max(1_000_000_000_00);

/**
 * How the expense is split. `equal` between the listed people; `shares` by
 * weight (2 for a couple); `exact` amounts in the currency it was paid in,
 * which must add up to the amount.
 */
export const splitBody = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("equal"), people: z.array(personId).min(1).max(30) }),
  z.object({ mode: z.literal("shares"), weights: z.array(z.object({ personId, weight: z.number().int().min(0).max(100) })).min(1).max(30) }),
  z.object({ mode: z.literal("exact"), amounts: z.array(z.object({ personId, amount: z.number().int().min(0) })).min(1).max(30) }),
]);
export type SplitBody = z.infer<typeof splitBody>;

export const expenseBody = z.object({
  title: z.string().trim().min(1).max(100),
  /** Minor units of `currency` (cents; whole yen, đồng, rupiah). */
  amount: cents,
  currency: currencyCode,
  /** Ledger currency per one unit of `currency`; omit for the rough default (always 1 for the ledger currency). */
  rate: z.number().positive().max(1_000_000).optional(),
  paidBy: personId,
  date: isoDate,
  category: z.enum(EXPENSE_CATEGORIES).default("other"),
  split: splitBody,
  notes: z.string().trim().max(500).optional(),
  /** What it was recorded from, e.g. "leg:lg_123" or "stay:st_1:ht_2", so the booking can show it's in the expenses. */
  source: z
    .string()
    .trim()
    .max(120)
    .regex(/^(leg|stay):[A-Za-z0-9_:-]+$/)
    .optional(),
  /** Set by a device that queued the expense offline: sending it again returns the one already saved instead of a copy. */
  clientRef: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/)
    .optional(),
});
export type ExpenseBody = z.input<typeof expenseBody>;

export const expensePatchBody = expenseBody.partial().extend({ version: z.number().int().nonnegative() });
export type ExpensePatchBody = z.input<typeof expensePatchBody>;

/** Record that `from` paid `to` back: a payment, not spending. */
export const settlementBody = z.object({
  from: personId,
  to: personId,
  /** Ledger-currency minor units. */
  amount: cents,
  date: isoDate.optional(),
});
export type SettlementBody = z.infer<typeof settlementBody>;

export const ledgerSettingsBody = z.object({ currency: currencyCode });
export const guestBody = z.object({ name: z.string().trim().min(1).max(60) });
export const mergeGuestBody = z.object({ guestId: personId, userId: personId });

export interface LedgerPerson {
  id: string;
  name: string;
  /** Members sign in; guests are travellers who haven't joined yet and can later be merged into their account. */
  kind: "member" | "guest";
}

export interface ExpenseView {
  id: string;
  kind: "expense" | "settlement";
  title: string;
  amount: number;
  currency: string;
  rate: number;
  /** The amount in the ledger currency. */
  ledgerAmount: number;
  paidBy: string;
  date: string;
  category: ExpenseCategory;
  splitMode: SplitMode;
  /** The split as it was asked for (null for expenses recorded before it was kept). */
  split: SplitBody | null;
  /** Ledger-currency shares; for a settlement, the person paid back. */
  shares: Share[];
  notes: string | null;
  /** What it was recorded from ("leg:…" or "stay:…"), when it came from a booking. */
  source: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface LedgerView {
  tripId: string;
  currency: string;
  people: LedgerPerson[];
  expenses: ExpenseView[];
  balances: Balance[];
  settleUp: Transfer[];
  totals: {
    /** Spending only (payments between people are not spending). */
    spent: number;
    byCategory: { category: ExpenseCategory; amount: number }[];
    /** Each person's share of the spending. */
    byPerson: { personId: string; amount: number }[];
  };
  canEdit: boolean;
}

/** The exchange rates the expense form starts from. */
export interface FxRatesView {
  /** "boc": the Bank of Canada's daily averages (with the table for currencies it doesn't publish); "table": the rough built-in table. */
  source: "boc" | "table";
  date: string | null;
  /** CAD per one unit of each currency. */
  cadPer: Record<string, number>;
  attribution: string | null;
}
