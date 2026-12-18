"use client";

import { balances, formatMoney, parseMoney, settleUp, splitEqual, type LedgerEntry, type Transfer } from "@gadaboo/rules";
import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ThumbDownIcon, ThumbUpIcon, XIcon } from "./icons";
import { Button, Input } from "./ui";

/*
 * "Try it yourself" on the welcome page: a sample group planning a long weekend in Lisbon, so someone signed out can
 * vote on ideas and split a bill before making an account. Nothing leaves the page and nothing is saved. The money
 * is worked out by the same rules the trip ledger uses, so the sums are the ones the real app would show.
 */

export type PersonId = "you" | "maya" | "jonah" | "priya";
export const PEOPLE: { id: PersonId; name: string; color: string }[] = [
  { id: "you", name: "You", color: "#f7941d" },
  { id: "maya", name: "Maya", color: "#0072b2" },
  { id: "jonah", name: "Jonah", color: "#009e73" },
  { id: "priya", name: "Priya", color: "#cc79a7" },
];
const NAME = Object.fromEntries(PEOPLE.map((p) => [p.id, p.name])) as Record<PersonId, string>;
const COLOR = Object.fromEntries(PEOPLE.map((p) => [p.id, p.color])) as Record<PersonId, string>;
const EVERYONE = PEOPLE.map((p) => p.id);

type Vote = -1 | 0 | 1;
const TAG_COLOR = { food: "var(--color-tag-food)", culture: "var(--color-tag-culture)", nature: "var(--color-tag-nature)", sport: "var(--color-tag-sport)" };

export interface DemoIdea {
  id: string;
  title: string;
  place: string;
  tag: keyof typeof TAG_COLOR;
  /** How the rest of the group has already voted. */
  votes: Partial<Record<Exclude<PersonId, "you">, Vote>>;
}

/** The ideas the group has gathered so far. The top three make the plan. */
export const IDEAS: DemoIdea[] = [
  { id: "sunset", title: "Sunset at Senhora do Monte", place: "Lisbon", tag: "nature", votes: { maya: 1, jonah: 1 } },
  { id: "pasteis", title: "Pastéis de Belém, warm from the oven", place: "Belém", tag: "food", votes: { maya: 1, priya: 1 } },
  { id: "fado", title: "Fado dinner in Alfama", place: "Lisbon", tag: "culture", votes: { jonah: 1 } },
  { id: "sintra", title: "Day trip to the palaces of Sintra", place: "Sintra", tag: "culture", votes: { maya: 1, jonah: -1, priya: 1 } },
  { id: "surf", title: "Surf lesson at Carcavelos", place: "Cascais", tag: "sport", votes: { maya: -1, jonah: 1, priya: -1 } },
];
export const PLAN_SIZE = 3;

export interface RankedIdea extends DemoIdea {
  score: number;
  ups: number;
  downs: number;
  mine: Vote;
}

/** The ideas best first: most votes, then fewest votes against, then the order they were added in. */
export function rankIdeas(ideas: readonly DemoIdea[], mine: Readonly<Record<string, Vote>>): RankedIdea[] {
  return ideas
    .map((idea, i) => {
      const all = [...Object.values(idea.votes), mine[idea.id] ?? 0];
      const ups = all.filter((v) => v === 1).length;
      const downs = all.filter((v) => v === -1).length;
      return { ...idea, score: ups - downs, ups, downs, mine: mine[idea.id] ?? 0, i };
    })
    .sort((a, b) => b.score - a.score || a.downs - b.downs || a.i - b.i)
    .map(({ i: _i, ...rest }) => rest);
}

/** What changed on the plan between two rankings, said in one line; null when the plan is the same. */
export function planChange(before: readonly RankedIdea[], after: readonly RankedIdea[]): string | null {
  const was = new Set(before.slice(0, PLAN_SIZE).map((i) => i.id));
  const now = new Set(after.slice(0, PLAN_SIZE).map((i) => i.id));
  const joined = after.slice(0, PLAN_SIZE).find((i) => !was.has(i.id));
  const left = before.slice(0, PLAN_SIZE).find((i) => !now.has(i.id));
  if (joined && left) return `Your vote put “${joined.title}” on the plan, and “${left.title}” dropped off.`;
  if (joined) return `Your vote put “${joined.title}” on the plan.`;
  if (left) return `“${left.title}” dropped off the plan.`;
  return null;
}

export interface DemoExpense {
  id: string;
  what: string;
  /** Euro cents. */
  amount: number;
  paidBy: PersonId;
  between: PersonId[];
}

/** What the group has spent before you arrive. */
export const STARTING_EXPENSES: DemoExpense[] = [
  { id: "flat", what: "Flat in Alfama, 3 nights", amount: 54000, paidBy: "maya", between: EVERYONE },
  { id: "market", what: "Dinner at the Time Out Market", amount: 9600, paidBy: "jonah", between: EVERYONE },
  { id: "train", what: "Train tickets to Sintra", amount: 2400, paidBy: "priya", between: EVERYONE },
];

/** Ideas for an expense of your own, to fill the form with one tap. */
const SUGGESTIONS = [
  { what: "Taxi from the airport", amount: "36" },
  { what: "Fado dinner", amount: "120" },
  { what: "Groceries for the flat", amount: "58.40" },
];

/** Everyone's balance and the fewest payments that settle the group, from the trip ledger's own rules. */
export function settle(expenses: readonly DemoExpense[]): { net: Record<PersonId, number>; transfers: Transfer[]; total: number } {
  const entries: LedgerEntry[] = expenses.map((e) => ({ paidBy: e.paidBy, amount: e.amount, shares: splitEqual(e.amount, e.between) }));
  const list = balances(entries, EVERYONE);
  const net = Object.fromEntries(list.map((b) => [b.personId, b.net])) as Record<PersonId, number>;
  return { net, transfers: settleUp(list), total: expenses.reduce((s, e) => s + e.amount, 0) };
}

const euros = (cents: number) => `€${formatMoney(Math.abs(cents), "EUR", { code: false })}`;
const reducedMotion = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

function Avatar({ id, size = "md", vote }: { id: PersonId; size?: "sm" | "md"; vote?: Vote }) {
  const dim = size === "sm" ? "h-6 w-6 text-[10px]" : "h-8 w-8 text-xs";
  return (
    <span
      className={`relative inline-flex ${dim} shrink-0 items-center justify-center rounded-full border-2 bg-card font-semibold text-ink`}
      style={{ borderColor: COLOR[id] }}
      title={vote === undefined ? NAME[id] : `${NAME[id]} voted ${vote > 0 ? "for" : "against"} it`}
    >
      {NAME[id][0]}
      {vote ? (
        <span
          className={`absolute -bottom-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full text-[9px] leading-none text-white ${vote > 0 ? "bg-ok" : "bg-err"}`}
          aria-hidden
        >
          {vote > 0 ? "+" : "−"}
        </span>
      ) : null}
    </span>
  );
}

/** Slides rows to their new places when the order changes (first, last, invert, play). */
function useReorderMotion(order: string) {
  const list = useRef<HTMLOListElement>(null);
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const next = new Map(rows.map((el) => [el.dataset.row!, el.getBoundingClientRect().top]));
    if (!reducedMotion()) {
      for (const el of rows) {
        const was = tops.current.get(el.dataset.row!);
        const now = next.get(el.dataset.row!)!;
        if (was === undefined || Math.abs(was - now) < 1) continue;
        el.animate([{ transform: `translateY(${was - now}px)` }, { transform: "translateY(0)" }], { duration: 420, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" });
      }
    }
    tops.current = next;
  }, [order]);
  return list;
}

function VotePanel({ onSay }: { onSay: (text: string) => void }) {
  const [mine, setMine] = useState<Record<string, Vote>>({});
  const [note, setNote] = useState<string | null>(null);
  const ranked = useMemo(() => rankIdeas(IDEAS, mine), [mine]);
  const list = useReorderMotion(ranked.map((i) => i.id).join());

  const vote = (id: string, v: Vote) => {
    const nextMine = { ...mine, [id]: mine[id] === v ? 0 : v };
    const said = planChange(ranked, rankIdeas(IDEAS, nextMine));
    setMine(nextMine);
    setNote(said);
    if (said) onSay(said);
  };

  return (
    <div>
      <p className="text-[15px] leading-relaxed text-ink-soft">
        Maya, Jonah and Priya have voted. Add yours: the three ideas the group likes most go on the plan.
      </p>
      <ol ref={list} className="mt-4 space-y-2.5" aria-label="Ideas, best first">
        {ranked.map((idea, rank) => {
          const onPlan = rank < PLAN_SIZE;
          return (
            <li
              key={idea.id}
              data-row={idea.id}
              data-testid={`idea-${idea.id}`}
              className={`relative flex items-center gap-3 rounded-xl border bg-card p-3 pr-2.5 transition-colors sm:gap-4 sm:p-3.5 ${onPlan ? "border-accent/70 shadow-[0_8px_24px_-16px_rgb(163_79_0/0.55)]" : "border-line"}`}
            >
              <span className="w-6 shrink-0 font-mono text-xs font-semibold tabular-nums text-ink-faint">{String(rank + 1).padStart(2, "0")}</span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-faint">
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: TAG_COLOR[idea.tag] }} aria-hidden />
                    <span className="capitalize">{idea.tag}</span> · {idea.place}
                  </span>
                  {onPlan ? <span className="whitespace-nowrap rounded-full bg-accent px-2 py-px text-[11px] font-semibold text-on-accent">On the plan</span> : null}
                </span>
                <span className="mt-1 block text-[15px] font-semibold leading-snug text-ink">{idea.title}</span>
                <span className="mt-1.5 flex items-center gap-1" aria-label={`${idea.ups} for, ${idea.downs} against`}>
                  {(Object.entries(idea.votes) as [PersonId, Vote][]).map(([who, v]) => (
                    <Avatar key={who} id={who} size="sm" vote={v} />
                  ))}
                  {idea.mine ? <Avatar id="you" size="sm" vote={idea.mine} /> : null}
                </span>
              </span>
              <span className="w-8 shrink-0 text-center font-mono text-sm font-semibold tabular-nums text-ink" aria-hidden>
                {idea.score > 0 ? `+${idea.score}` : idea.score}
              </span>
              <span className="flex shrink-0 flex-col gap-1 sm:flex-row">
                <button
                  type="button"
                  aria-pressed={idea.mine === 1}
                  aria-label={`Vote for ${idea.title}`}
                  onClick={() => vote(idea.id, 1)}
                  className={`flex h-9 w-9 items-center justify-center rounded-lg border transition-[color,background-color,border-color,transform] active:scale-90 ${idea.mine === 1 ? "border-ok bg-ok text-on-ok" : "border-line text-ink-soft hover:border-ok hover:text-ok"}`}
                >
                  <ThumbUpIcon />
                </button>
                <button
                  type="button"
                  aria-pressed={idea.mine === -1}
                  aria-label={`Vote against ${idea.title}`}
                  onClick={() => vote(idea.id, -1)}
                  className={`flex h-9 w-9 items-center justify-center rounded-lg border transition-[color,background-color,border-color,transform] active:scale-90 ${idea.mine === -1 ? "border-err bg-err text-on-err" : "border-line text-ink-soft hover:border-err hover:text-err"}`}
                >
                  <ThumbDownIcon />
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 min-h-[1.5rem] text-sm font-medium text-accent-text" data-testid="plan-note">
        {note ?? (Object.values(mine).some(Boolean) ? "The plan stays the same. Try a vote on one of the ideas just below the line." : "")}
      </p>
    </div>
  );
}

function SplitPanel({ onSay }: { onSay: (text: string) => void }) {
  const [added, setAdded] = useState<DemoExpense[]>([]);
  const [what, setWhat] = useState("");
  const [amount, setAmount] = useState("");
  const [paidBy, setPaidBy] = useState<PersonId>("you");
  const [between, setBetween] = useState<PersonId[]>(EVERYONE);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const expenses = [...STARTING_EXPENSES, ...added];
  const { net, transfers, total } = settle(expenses);
  const biggest = Math.max(1, ...Object.values(net).map(Math.abs));

  const add = (e: FormEvent) => {
    e.preventDefault();
    const cents = parseMoney(amount, "EUR");
    if (!cents) return setError("Type an amount in euros, like 36 or 58.40.");
    if (cents > 1_000_000) return setError("Keep it under €10,000 for the sample trip.");
    if (!between.length) return setError("Split it between at least one person.");
    const label = what.trim() || "Something for the group";
    setAdded((a) => [...a, { id: `${ids}-${a.length}-${Date.now()}`, what: label.slice(0, 60), amount: cents, paidBy, between }]);
    setWhat("");
    setAmount("");
    setError(null);
    onSay(`Added ${label}, ${euros(cents)}, paid by ${paidBy === "you" ? "you" : NAME[paidBy]}. The balances below are updated.`);
  };

  const toggle = (id: PersonId) => setBetween((b) => (b.includes(id) ? b.filter((x) => x !== id) : EVERYONE.filter((x) => x === id || b.includes(x))));
  const mine = net.you;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8">
      <div>
        <p className="text-[15px] leading-relaxed text-ink-soft">Add something you paid for. Gadaboo splits it and works out the fewest payments that square everyone up.</p>
        <form onSubmit={add} className="mt-4 space-y-3 rounded-xl border border-line bg-card p-4" aria-label="Add an expense">
          <div className="flex flex-wrap gap-1.5" aria-label="Fill in an example">
            {SUGGESTIONS.map((s) => (
              <button
                key={s.what}
                type="button"
                onClick={() => {
                  setWhat(s.what);
                  setAmount(s.amount);
                  setError(null);
                }}
                className="rounded-full border border-line px-2.5 py-1 text-xs font-medium text-ink-soft transition-colors hover:border-ink-faint hover:text-ink"
              >
                {s.what} · €{s.amount}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
            <div>
              <label htmlFor={`${ids}-what`} className="mb-1 block text-xs font-semibold text-ink-soft">
                What for
              </label>
              <Input id={`${ids}-what`} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="Taxi, tickets, dinner…" maxLength={60} />
            </div>
            <div>
              <label htmlFor={`${ids}-amount`} className="mb-1 block text-xs font-semibold text-ink-soft">
                Amount (€)
              </label>
              <Input id={`${ids}-amount`} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" className="tabular-nums" />
            </div>
          </div>
          <fieldset>
            <legend className="mb-1 text-xs font-semibold text-ink-soft">Paid by</legend>
            <div className="flex flex-wrap gap-1.5">
              {PEOPLE.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={paidBy === p.id}
                  onClick={() => setPaidBy(p.id)}
                  className={`flex items-center gap-1.5 rounded-full border py-0.5 pl-0.5 pr-2.5 text-xs font-semibold transition-colors ${paidBy === p.id ? "border-ink bg-ink text-paper" : "border-line text-ink-soft hover:border-ink-faint"}`}
                >
                  <Avatar id={p.id} size="sm" />
                  {p.name}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-1 text-xs font-semibold text-ink-soft">Split between</legend>
            <div className="flex flex-wrap gap-1.5">
              <label className="flex cursor-pointer items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs font-semibold text-ink-soft has-checked:border-ink-faint has-checked:text-ink">
                <input
                  type="checkbox"
                  checked={between.length === EVERYONE.length}
                  onChange={() => setBetween((b) => (b.length === EVERYONE.length ? [] : EVERYONE))}
                  className="accent-ink"
                />
                Whole group
              </label>
              {PEOPLE.map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs font-medium text-ink-soft has-checked:border-ink-faint has-checked:text-ink">
                  <input type="checkbox" checked={between.includes(p.id)} onChange={() => toggle(p.id)} className="accent-ink" />
                  {p.name}
                </label>
              ))}
            </div>
          </fieldset>
          {error ? (
            <p className="text-sm font-medium text-err" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" variant="primary" className="w-full">
            Add expense
          </Button>
        </form>

        <ul className="mt-4 divide-y divide-line rounded-xl border border-line bg-card" aria-label="Expenses">
          {expenses.map((e) => (
            <li key={e.id} className="stagger flex items-center gap-3 px-3.5 py-2.5">
              <Avatar id={e.paidBy} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">{e.what}</span>
                <span className="block text-xs text-ink-faint">
                  {e.paidBy === "you" ? "You" : NAME[e.paidBy]} paid · split {e.between.length === EVERYONE.length ? "four ways" : `between ${e.between.map((p) => NAME[p]).join(", ")}`}
                </span>
              </span>
              <span className="font-mono text-sm font-semibold tabular-nums text-ink">{euros(e.amount)}</span>
              {added.some((a) => a.id === e.id) ? (
                <button
                  type="button"
                  aria-label={`Remove ${e.what}`}
                  onClick={() => setAdded((a) => a.filter((x) => x.id !== e.id))}
                  className="-mr-1 flex h-7 w-7 items-center justify-center rounded-md text-ink-faint hover:bg-paper-2 hover:text-ink"
                >
                  <XIcon />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-4">
        <div className="rounded-xl bg-board p-5 text-amber-soft">
          <div className="text-xs">Your balance · trip total {euros(total)}</div>
          <div className="mt-1.5 text-3xl font-bold leading-none tracking-tight text-white tabular-nums" data-testid="your-balance">
            {mine === 0 ? "All square" : mine > 0 ? `You get back ${euros(mine)}` : `You owe ${euros(mine)}`}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-card p-4">
          <h4 className="text-sm font-semibold text-ink">Balances</h4>
          <ul className="mt-3 space-y-2.5">
            {PEOPLE.map((p) => {
              const n = net[p.id];
              const w = (Math.abs(n) / biggest) * 50;
              return (
                <li key={p.id} className="grid grid-cols-[5rem_minmax(0,1fr)_6.5rem] items-center gap-2 text-sm">
                  <span className="flex items-center gap-2 font-semibold text-ink">
                    <Avatar id={p.id} size="sm" />
                    {p.name}
                  </span>
                  <span className="relative h-2 rounded-full bg-paper-2" aria-hidden>
                    <span className="absolute inset-y-0 left-1/2 w-px bg-line" />
                    <span
                      className={`absolute inset-y-0 rounded-full transition-[left,width] duration-500 ${n >= 0 ? "bg-ok" : "bg-err"}`}
                      style={{ left: n >= 0 ? "50%" : `${50 - w}%`, width: `${w}%` }}
                    />
                  </span>
                  <span className={`text-right font-mono text-xs font-semibold tabular-nums ${n > 0 ? "text-ok" : n < 0 ? "text-err" : "text-ink-faint"}`}>
                    {n > 0 ? "+" : n < 0 ? "−" : ""}
                    {euros(n)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="ticket overflow-hidden">
          <div className="px-4 pb-3 pt-4">
            <h4 className="text-sm font-semibold text-ink">To settle up</h4>
            <p className="mt-1 text-xs text-ink-faint">
              {transfers.length} payment{transfers.length === 1 ? "" : "s"} square{transfers.length === 1 ? "s" : ""} the whole group.
            </p>
          </div>
          <div className="perf-x" />
          <ul className="space-y-2 px-4 pb-4 pt-3" data-testid="transfers">
            {transfers.length ? (
              transfers.map((t) => (
                <li key={`${t.from}-${t.to}`} className="flex items-center gap-2 text-sm text-ink">
                  <Avatar id={t.from as PersonId} size="sm" />
                  <span className="font-semibold">{NAME[t.from as PersonId]}</span>
                  <span className="text-ink-faint" aria-label="pays">
                    →
                  </span>
                  <Avatar id={t.to as PersonId} size="sm" />
                  <span className="font-semibold">{NAME[t.to as PersonId]}</span>
                  <span className="ml-auto font-mono font-semibold tabular-nums">{euros(t.cents)}</span>
                </li>
              ))
            ) : (
              <li className="text-sm text-ink-soft">Everyone is square.</li>
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}

const TABS = [
  { id: "vote", label: "Vote on ideas" },
  { id: "split", label: "Split the costs" },
] as const;
type TabId = (typeof TABS)[number]["id"];

/** The sample trip to play with, under the globe, before the footer. */
export function TryIt() {
  const [tab, setTab] = useState<TabId>("vote");
  const [said, setSaid] = useState("");
  const [round, setRound] = useState(0);
  const base = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + TABS.length) % TABS.length;
    setTab(TABS[next]!.id);
    tabRefs.current[next]?.focus();
  };

  return (
    <section id="try-it" aria-labelledby={`${base}-title`} className="mx-auto w-full max-w-6xl scroll-mt-6 px-4 pt-16 sm:px-6 sm:pt-24">
      <div className="max-w-2xl">
        <h2 id={`${base}-title`} className="title text-3xl leading-[1.05] text-ink sm:text-[2.75rem]">
          Plan a weekend in Lisbon with a sample group.
        </h2>
        <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-ink-soft">
          Try it, no account needed. Maya, Jonah and Priya have made a start: vote on their ideas and add what you paid, and watch the plan change. Nothing here is saved.
        </p>
      </div>

      <div className="mt-8 overflow-hidden rounded-[14px] border border-line bg-paper shadow-[var(--lift)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-card px-3 pt-3 sm:px-5">
          <div role="tablist" aria-label="What to try" className="flex gap-1">
            {TABS.map((t, i) => (
              <button
                key={t.id}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                role="tab"
                id={`${base}-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`${base}-panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => onKey(e, i)}
                className={`-mb-px flex items-center gap-2 rounded-t-lg border border-b-0 px-3.5 py-2.5 text-sm font-semibold transition-colors ${tab === t.id ? "border-line bg-paper text-ink" : "border-transparent text-ink-soft hover:text-ink"}`}
              >
                <span className={`font-mono text-[11px] ${tab === t.id ? "text-accent-text" : "text-ink-faint"}`}>{String(i + 1).padStart(2, "0")}</span>
                {t.label}
              </button>
            ))}
          </div>
          <div className="mb-2 flex items-center gap-3">
            <span className="flex -space-x-1.5" aria-label="The group: you, Maya, Jonah and Priya">
              {PEOPLE.map((p) => (
                <Avatar key={p.id} id={p.id} size="sm" />
              ))}
            </span>
            <button
              type="button"
              onClick={() => {
                setRound((r) => r + 1);
                setSaid("The sample trip is back to how it started.");
              }}
              className="text-xs font-semibold text-sky underline-offset-4 hover:underline"
            >
              Start over
            </button>
          </div>
        </div>
        {TABS.map((t) => (
          <div
            key={`${t.id}-${round}`}
            role="tabpanel"
            id={`${base}-panel-${t.id}`}
            aria-labelledby={`${base}-tab-${t.id}`}
            hidden={tab !== t.id}
            className="p-4 sm:p-6"
          >
            {t.id === "vote" ? <VotePanel onSay={setSaid} /> : <SplitPanel onSay={setSaid} />}
          </div>
        ))}
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>

      <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
        <a href="#sign-in" className={`inline-flex h-11 items-center rounded-lg bg-accent px-5 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-hover`}>
          Plan your own trip
        </a>
        <span className="text-sm text-ink-soft">Invite your group with one link. Everyone sees the same plan.</span>
      </div>
    </section>
  );
}
