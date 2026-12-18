"use client";

import type { Taste, TasteInput, TastePair, TastePlace } from "@gadaboo/contracts";
import {
  DIETS,
  DIET_LABEL,
  EATING,
  EATING_LABEL,
  INTERESTS,
  INTEREST_LABEL,
  MAX_TASTE_TAGS,
  PACES,
  PACE_LABEL,
  SPEND_AREAS,
  dietFlags,
  type AdventurousEating,
  type Diet,
  type DietIdea,
  type Interest,
  type SpendArea,
  type Tone,
  type TripPace,
} from "@gadaboo/rules";
import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "@/lib/auth";
import { useDialogFocus } from "@/lib/focus";
import { answeredTaste, useMyTaste, useSaveTaste, useTastePairs } from "@/lib/taste-quiz";
import { HeartIcon } from "./icons";
import { Button, ErrorNote, Input, Spinner } from "./ui";

/**
 * The one-minute taste quiz (spec feature 6). Every step can be skipped, and "Not now" leaves it for later. The
 * answers follow the person to every trip: the others see the persona line and interests, never the food notes.
 */

const SPEND_LABEL: Record<SpendArea, string> = { stays: "Places to stay", food: "Food", activities: "Things to do", transport: "Getting around" };
const TONE_LABEL: Record<Tone, { title: string; detail: string }> = {
  short: { title: "Short", detail: "Just the answer" },
  chatty: { title: "Chatty", detail: "A bit more detail" },
};

const STEPS = ["pace", "interests", "pairs", "food", "money", "tone"] as const;
type Step = (typeof STEPS)[number] | "done";

const TITLES: Record<(typeof STEPS)[number], string> = {
  pace: "How do you like to travel?",
  interests: `What are you into? Up to ${MAX_TASTE_TAGS}.`,
  pairs: "This or that?",
  food: "Anything about food?",
  money: "Where would you spend or save?",
  tone: "How should Gadaboo talk to you?",
};

function Choice({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      data-testid={testId}
      className={`rounded-xl border px-3 py-2 text-left text-sm transition-colors ${on ? "border-ink bg-paper ring-1 ring-ink" : "border-line bg-card hover:border-ink-faint"}`}
    >
      {children}
    </button>
  );
}

function Chip({ on, onClick, children, disabled }: { on: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-8 items-center rounded-full border px-3 text-sm transition-colors disabled:opacity-40 ${on ? "border-ink bg-ink text-paper" : "border-line bg-card text-ink hover:border-ink-faint"}`}
    >
      {children}
    </button>
  );
}

const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

function PlaceCard({ place, picked, onPick }: { place: TastePlace; picked: boolean; onPick: () => void }) {
  const photo = place.photo?.kind === "image" ? place.photo : null;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={picked}
      className={`group relative flex h-40 flex-col justify-end overflow-hidden rounded-xl border text-left sm:h-48 ${picked ? "border-ink ring-2 ring-ink" : "border-line"}`}
      data-testid="taste-place"
    >
      {photo ? (
        <img src={photo.url} alt="" className="absolute inset-0 h-full w-full object-cover transition-transform group-hover:scale-105" loading="lazy" />
      ) : (
        <div className="absolute inset-0 bg-board" aria-hidden />
      )}
      <div className="relative bg-gradient-to-t from-black/85 via-black/50 to-transparent px-3 pb-2.5 pt-8 text-white">
        <div className="text-sm font-semibold leading-tight">{place.title}</div>
        <div className="text-[11px] text-white/75">
          {place.cityName}
          {place.category ? ` · ${place.category.replace(/_/g, " ")}` : ""}
        </div>
        {photo ? <div className="mt-0.5 truncate text-[9px] text-white/55">Photo: {photo.credit.author ?? "Wikimedia Commons"}</div> : null}
      </div>
    </button>
  );
}

/** The quiz in a dialog. `onClose(true)` after saving, `onClose(false)` for "Not now" or closing it. */
export function TasteQuizDialog({ onClose, intro }: { onClose: (saved: boolean) => void; intro?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  useDialogFocus(box, () => onClose(false), first);
  // On the body, so a card row it opens from (scrolling, masked at its edges) can't clip it or stack it under the page.
  return createPortal(
    <div ref={box} className="fixed inset-0 z-[65] grid place-items-center p-3 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="taste-title" data-testid="taste-quiz">
      <div className="stage-backdrop absolute inset-0 bg-board/50" aria-hidden onClick={() => onClose(false)} />
      <div className="stage-dialog relative max-h-[92svh] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-card p-5 shadow-2xl">
        <TasteQuiz onClose={onClose} intro={intro} firstRef={first} />
      </div>
    </div>,
    document.body,
  );
}

function TasteQuiz({ onClose, intro, firstRef }: { onClose: (saved: boolean) => void; intro?: string; firstRef: React.RefObject<HTMLButtonElement | null> }) {
  const mine = useMyTaste();
  const before = answeredTaste(mine.data);
  const save = useSaveTaste();
  const pairs = useTastePairs(true);
  const [step, setStep] = useState<Step>("pace");
  const [pace, setPace] = useState<TripPace | null>(before?.pace ?? null);
  const [tags, setTags] = useState<Interest[]>(before?.tags ?? []);
  const [picks, setPicks] = useState<Record<number, "a" | "b">>({});
  const [diet, setDiet] = useState<Diet[]>(before?.diet ?? []);
  const [allergies, setAllergies] = useState(before?.allergies ?? "");
  const [eating, setEating] = useState<AdventurousEating | null>(before?.adventurousEating ?? null);
  const [splurge, setSplurge] = useState<SpendArea[]>(before?.splurge ?? []);
  const [saveOn, setSaveOn] = useState<SpendArea[]>(before?.save ?? []);
  const [tone, setTone] = useState<Tone | null>(before?.tone ?? null);
  const [persona, setPersona] = useState("");
  const [result, setResult] = useState<Taste | null>(null);

  const list: TastePair[] = pairs.data?.pairs ?? [];
  const index = step === "done" ? STEPS.length : STEPS.indexOf(step);
  const next = () => setStep(STEPS[index + 1] ?? "done");
  const back = () => setStep(STEPS[Math.max(0, index - 1)]!);

  const body = (): TasteInput => {
    const likes = list.flatMap((p, i) => (picks[i] ? [p[picks[i]!].id] : []));
    const dislikes = list.flatMap((p, i) => (picks[i] ? [p[picks[i] === "a" ? "b" : "a"].id] : []));
    return {
      pace,
      tags,
      likes: likes.length ? likes : (before?.likes ?? []),
      dislikes: likes.length ? dislikes : (before?.dislikes ?? []),
      diet,
      allergies: allergies.trim(),
      adventurousEating: eating,
      splurge,
      save: saveOn,
      tone,
      // A line they wrote before stays theirs unless they change it on the last step.
      persona: before?.personaBy === "you" ? before.persona : null,
    };
  };

  const finish = async () => {
    const view = await save.mutateAsync(body());
    setResult(view.taste);
    setPersona(view.taste?.persona ?? "");
    setStep("done");
  };

  const notNow = async () => {
    // "Not now" is remembered only for someone who never answered, so the quiz isn't offered again and again.
    if (!mine.data?.asked) await save.mutateAsync({ skipped: true }).catch(() => undefined);
    onClose(false);
  };

  if (step === "done" && result) {
    return (
      <div className="space-y-4">
        <h2 id="taste-title" className="text-lg font-semibold">
          This is you
        </h2>
        <p className="text-sm text-ink-soft">Your group sees this line and your interests. Change the line if it isn&apos;t you.</p>
        <Input value={persona} maxLength={120} onChange={(e) => setPersona(e.target.value)} aria-label="Your persona line" data-testid="taste-persona" />
        {result.tags.length ? <p className="text-sm text-ink-soft">Into {result.tags.map((t) => INTEREST_LABEL[t].toLowerCase()).join(", ")}</p> : null}
        {save.error ? <ErrorNote error={save.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="primary"
            disabled={save.isPending}
            onClick={async () => {
              const line = persona.trim();
              if (line && line !== result.persona) await save.mutateAsync({ ...body(), persona: line });
              onClose(true);
            }}
            data-testid="taste-done"
          >
            Done
          </Button>
        </div>
      </div>
    );
  }

  const current = step === "done" ? "tone" : step;
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-faint">
            Your taste · {index + 1} of {STEPS.length}
          </div>
          <h2 id="taste-title" className="mt-1 text-lg font-semibold">
            {TITLES[current]}
          </h2>
          {intro && index === 0 ? <p className="mt-1 text-sm text-ink-soft">{intro}</p> : null}
        </div>
        <Button ref={firstRef} variant="ghost" size="sm" onClick={() => void notNow()} data-testid="taste-not-now">
          Not now
        </Button>
      </div>

      {current === "pace" ? (
        <div className="grid gap-2 sm:grid-cols-3">
          {PACES.map((p) => (
            <Choice key={p} on={pace === p} onClick={() => setPace(pace === p ? null : p)}>
              <span className="block font-medium">{PACE_LABEL[p].title}</span>
              <span className="block text-xs text-ink-soft">{PACE_LABEL[p].detail}</span>
            </Choice>
          ))}
        </div>
      ) : null}

      {current === "interests" ? (
        <div className="flex flex-wrap gap-2">
          {INTERESTS.map((i) => (
            <Chip key={i} on={tags.includes(i)} disabled={!tags.includes(i) && tags.length >= MAX_TASTE_TAGS} onClick={() => setTags((l) => toggle(l, i))}>
              {INTEREST_LABEL[i]}
            </Chip>
          ))}
        </div>
      ) : null}

      {current === "pairs" ? (
        pairs.isPending ? (
          <Spinner label="Finding places" />
        ) : list.length ? (
          <div className="space-y-4">
            {list.map((pair, i) => (
              <fieldset key={pair.question} className="space-y-1.5">
                <legend className="text-sm font-medium">{pair.question}</legend>
                <div className="grid grid-cols-2 gap-2">
                  <PlaceCard place={pair.a} picked={picks[i] === "a"} onPick={() => setPicks((p) => ({ ...p, [i]: p[i] === "a" ? undefined! : "a" }))} />
                  <PlaceCard place={pair.b} picked={picks[i] === "b"} onPick={() => setPicks((p) => ({ ...p, [i]: p[i] === "b" ? undefined! : "b" }))} />
                </div>
              </fieldset>
            ))}
          </div>
        ) : (
          <p className="text-sm text-ink-soft">No places to compare here yet. Skip this one.</p>
        )
      ) : null}

      {current === "food" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {DIETS.map((d) => (
              <Chip key={d} on={diet.includes(d)} onClick={() => setDiet((l) => toggle(l, d))}>
                {DIET_LABEL[d]}
              </Chip>
            ))}
          </div>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Allergies</span>
            <Input value={allergies} maxLength={200} onChange={(e) => setAllergies(e.target.value)} placeholder="Peanuts, shellfish" data-testid="taste-allergies" />
            <span className="block text-xs text-ink-soft">Only Gadaboo&apos;s agent sees this, to warn you. Your group never does.</span>
          </label>
          <div className="grid gap-2 sm:grid-cols-3">
            {EATING.map((e) => (
              <Choice key={e} on={eating === e} onClick={() => setEating(eating === e ? null : e)}>
                {EATING_LABEL[e]}
              </Choice>
            ))}
          </div>
        </div>
      ) : null}

      {current === "money" ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="text-sm font-medium">Worth paying more for</div>
            <div className="flex flex-wrap gap-2">
              {SPEND_AREAS.map((s) => (
                <Chip key={s} on={splurge.includes(s)} onClick={() => (setSplurge((l) => toggle(l, s)), setSaveOn((l) => l.filter((x) => x !== s)))}>
                  {SPEND_LABEL[s]}
                </Chip>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-sm font-medium">Happy to keep cheap</div>
            <div className="flex flex-wrap gap-2">
              {SPEND_AREAS.map((s) => (
                <Chip key={s} on={saveOn.includes(s)} onClick={() => (setSaveOn((l) => toggle(l, s)), setSplurge((l) => l.filter((x) => x !== s)))}>
                  {SPEND_LABEL[s]}
                </Chip>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {current === "tone" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(TONE_LABEL) as Tone[]).map((t) => (
            <Choice key={t} on={tone === t} onClick={() => setTone(tone === t ? null : t)}>
              <span className="block font-medium">{TONE_LABEL[t].title}</span>
              <span className="block text-xs text-ink-soft">{TONE_LABEL[t].detail}</span>
            </Choice>
          ))}
        </div>
      ) : null}

      {save.error ? <ErrorNote error={save.error} /> : null}
      <div className="flex items-center gap-2 border-t border-line pt-3">
        {index > 0 ? (
          <Button variant="ghost" onClick={back}>
            Back
          </Button>
        ) : null}
        <span className="ml-auto" />
        {current !== "tone" ? (
          <>
            <Button variant="ghost" onClick={next} data-testid="taste-skip">
              Skip
            </Button>
            <Button variant="primary" onClick={next} data-testid="taste-next">
              Next
            </Button>
          </>
        ) : (
          <Button variant="primary" disabled={save.isPending} onClick={() => void finish()} data-testid="taste-save">
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        )}
      </div>
    </div>
  );
}

/** "Take the one-minute taste quiz": shown until the person answers it or says "Not now". */
export function TasteNudge({ intro, layout = "row" }: { intro?: string; layout?: "row" | "card" }) {
  const { me } = useAuth();
  const mine = useMyTaste();
  const save = useSaveTaste();
  const [open, setOpen] = useState(false);
  if (!me || me.isDemo || !mine.data || mine.data.asked) return open ? <TasteQuizDialog onClose={() => setOpen(false)} intro={intro} /> : null;
  if (layout === "card") {
    return (
      <>
        <div className="home-card home-card-lift flex flex-col overflow-hidden" data-testid="taste-nudge">
          <div className="home-dots relative grid h-36 shrink-0 place-items-center rounded-t-[19px] bg-accent/10 text-accent-text" aria-hidden>
            <span className="absolute left-4 top-3 font-mono text-[10px] uppercase tracking-[0.25em] text-ink-faint">Set up · one minute</span>
            <span className="grid h-16 w-16 place-items-center rounded-2xl border border-accent/40 bg-card shadow-[var(--lift)]">
              <HeartIcon width={30} height={30} />
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col border-t-2 border-dashed border-line px-4 pb-4 pt-4">
            <p className="text-lg font-semibold leading-snug">Tell Gadaboo your taste</p>
            <p className="mt-1.5 text-sm text-ink-soft">Every question is optional. Ideas and the agent fit you better from day one.</p>
            <div className="mt-auto flex items-center gap-2 pt-3">
              <Button variant="primary" onClick={() => setOpen(true)} data-testid="taste-start">
                Take the quiz
              </Button>
              <Button variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ skipped: true })}>
                Not now
              </Button>
            </div>
          </div>
        </div>
        {open ? <TasteQuizDialog onClose={() => setOpen(false)} intro={intro} /> : null}
      </>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3" data-testid="taste-nudge">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Tell Gadaboo your taste</p>
          <p className="text-sm text-ink-soft">One minute, every question optional. Ideas and the agent fit you better from day one.</p>
        </div>
        <Button variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ skipped: true })}>
          Not now
        </Button>
        <Button variant="primary" onClick={() => setOpen(true)} data-testid="taste-start">
          Take the quiz
        </Button>
      </div>
      {open ? <TasteQuizDialog onClose={() => setOpen(false)} intro={intro} /> : null}
    </>
  );
}

/** "Your taste" on /me: the persona line and answers, with a button to take the quiz again. */
export function TasteSummary() {
  const mine = useMyTaste();
  const [open, setOpen] = useState(false);
  const taste = answeredTaste(mine.data);
  if (mine.isPending) return <Spinner />;
  return (
    <section className="space-y-3 rounded-2xl border border-line bg-card p-4" aria-labelledby="your-taste" data-testid="taste-summary">
      <div className="flex items-center justify-between gap-3">
        <h2 id="your-taste" className="font-semibold">
          Your taste
        </h2>
        <Button size="sm" onClick={() => setOpen(true)} data-testid="taste-edit">
          {taste ? "Change" : "Take the quiz"}
        </Button>
      </div>
      {taste ? (
        <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
          {taste.persona ? (
            <>
              <dt className="text-ink-soft">Persona</dt>
              <dd className="font-medium">{taste.persona}</dd>
            </>
          ) : null}
          <dt className="text-ink-soft">Pace</dt>
          <dd>{taste.pace ? PACE_LABEL[taste.pace].title : "Not said"}</dd>
          <dt className="text-ink-soft">Into</dt>
          <dd>{taste.tags.length ? taste.tags.map((t) => INTEREST_LABEL[t]).join(", ") : "Not said"}</dd>
          <dt className="text-ink-soft">Food</dt>
          <dd>{[...taste.diet.map((d) => DIET_LABEL[d]), taste.allergies ? `Allergies: ${taste.allergies}` : "", taste.adventurousEating ? EATING_LABEL[taste.adventurousEating] : ""].filter(Boolean).join(" · ") || "Not said"}</dd>
          <dt className="text-ink-soft">Talk</dt>
          <dd>{taste.tone ? TONE_LABEL[taste.tone].title : "Not said"}</dd>
        </dl>
      ) : (
        <p className="text-sm text-ink-soft">A one-minute quiz so ideas, plans and the agent fit you. Every question is optional.</p>
      )}
      <p className="text-xs text-ink-faint">Your group sees your persona line and interests. Your food notes stay with you and the agent.</p>
      {open ? <TasteQuizDialog onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

/** "May have pork": warnings on a food idea from your own diet and allergies. A warning, never a promise. */
export function DietFlags({ idea, className = "" }: { idea: DietIdea; className?: string }) {
  const mine = useMyTaste();
  const taste = answeredTaste(mine.data);
  if (!taste || (!taste.diet.length && !taste.allergies)) return null;
  const flags = dietFlags(idea, taste);
  if (!flags.length) return null;
  return (
    <span className={`inline-flex flex-wrap gap-1.5 ${className}`} data-testid="diet-flags">
      {flags.map((f) => (
        <span key={f.label} className="rounded-full bg-warn px-2 py-0.5 text-[11px] font-medium text-on-warn">
          {f.label}
        </span>
      ))}
    </span>
  );
}
