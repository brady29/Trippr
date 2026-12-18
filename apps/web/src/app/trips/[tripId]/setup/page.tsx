"use client";

import type { SetupStep, TripSetupDraft, TripSetupResult } from "@gadaboo/contracts";
import { shortDate } from "@gadaboo/rules";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { cad, forGroup, roughCad } from "@/components/budget-panel";
import { useConfirm } from "@/components/confirm";
import { CheckIcon } from "@/components/icons";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { Button, ErrorNote, Panel, Spinner, Tag } from "@/components/ui";
import { api } from "@/lib/api";
import { useTrip } from "@/lib/queries";
import { PLANNER_NAME, useTripSetup } from "@/lib/setup";
import { routeHref } from "@/lib/routes";
import { addSeedIdeas, seedIdeasLine, takePendingIdeas, type PendingIdeas } from "@/lib/seed";
import { keys, refreshAfter } from "@/lib/query-keys";

function StepRow({ step }: { step: SetupStep }) {
  const icon =
    step.status === "done" ? (
      <span className="grid h-5 w-5 place-items-center rounded-full bg-ok text-on-ok">
        <CheckIcon className="h-3 w-3" />
      </span>
    ) : step.status === "working" ? (
      <span className="grid h-5 w-5 place-items-center">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-accent" />
      </span>
    ) : step.status === "skipped" ? (
      <span className="grid h-5 w-5 place-items-center rounded-full bg-paper-2 text-[10px] text-ink-faint">–</span>
    ) : (
      <span className="grid h-5 w-5 place-items-center rounded-full border border-line" />
    );
  return (
    <li className="flex items-start gap-3 py-2" data-status={step.status}>
      {icon}
      <div className="min-w-0">
        <p className={`text-sm ${step.status === "waiting" ? "text-ink-faint" : "font-medium"}`}>{step.label}</p>
        {step.detail ? <p className="text-xs text-ink-soft">{step.detail}</p> : null}
      </div>
    </li>
  );
}

function Working({ steps }: { steps: SetupStep[] }) {
  return (
    <Panel title="Setting up your trip">
      <p className="text-sm text-ink-soft">I&apos;m reading your answers and drafting a first route. It usually takes under a minute, and I&apos;ll keep going if you leave this page.</p>
      <ol className="mt-2 divide-y divide-line" aria-label="Progress" data-testid="setup-steps">
        {steps.map((s) => (
          <StepRow key={s.key} step={s} />
        ))}
      </ol>
    </Panel>
  );
}

/**
 * The rules' first route, on the trip already, while the AI planner works on the real plan: the stops and a way to
 * open them, with the progress underneath. The plan replaces it here (and on the route) when it is done.
 */
function Draft({ tripId, draft, steps }: { tripId: string; draft: TripSetupDraft; steps: SetupStep[] }) {
  const nights = draft.stops.reduce((n, s) => n + s.nights, 0);
  const working = steps.find((s) => s.status === "working");
  return (
    <div className="space-y-4" data-testid="setup-draft">
      <section className="rounded-2xl border border-line bg-card p-4 sm:p-5" aria-busy="true">
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone="amber">First draft</Tag>
          {nights ? <Tag>{nights} nights</Tag> : null}
          <Tag>
            {draft.stops.length} stop{draft.stops.length === 1 ? "" : "s"}
          </Tag>
        </div>
        <p role="status" className="mt-3 flex items-center gap-2 text-[15px] font-medium" data-testid="setup-refining">
          <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden="true" />
          Gadaboo is refining this plan…
        </p>
        <p className="mt-1 text-sm text-ink-soft">
          Here&apos;s a first route to look at while I work out the details. I&apos;ll swap in the full plan, with places to stay and ideas, when it&apos;s ready.
          {working?.detail ? <span className="text-ink-faint"> {working.detail}.</span> : null}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href={routeHref(tripId, draft.routeId)} className="inline-flex h-10 items-center rounded-lg border border-line bg-card px-3.5 text-sm font-medium hover:border-ink-faint">
            Open the draft route
          </Link>
        </div>
      </section>

      <Panel title="The route so far">
        <ol className="space-y-3" data-testid="setup-draft-stops">
          {draft.stops.map((s, i) => (
            <li key={s.stopId} className="flex gap-3">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-board font-mono text-xs text-amber">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold">{s.cityName}</span>
                  <span className="text-sm text-ink-soft">
                    {s.nights} night{s.nights === 1 ? "" : "s"} · from {shortDate(s.arrive)}
                  </span>
                </p>
                {s.mustDos.length ? <p className="mt-1 text-xs font-medium text-accent-text">For: {s.mustDos.join(", ")}</p> : null}
              </div>
            </li>
          ))}
        </ol>
      </Panel>

      <Panel title="Still working on">
        <ol className="divide-y divide-line" aria-label="Progress" data-testid="setup-steps">
          {steps.map((s) => (
            <StepRow key={s.key} step={s} />
          ))}
        </ol>
      </Panel>
    </div>
  );
}

function Result({ tripId, result, travellers }: { tripId: string; result: TripSetupResult; travellers: number }) {
  const nights = result.stops.reduce((n, s) => n + s.nights, 0);
  const byCity = new Map<string, { name: string; stays: TripSetupResult["stays"]; ideas: TripSetupResult["ideas"] }>();
  for (const s of result.stops) if (!byCity.has(s.cityCode)) byCity.set(s.cityCode, { name: s.cityName, stays: [], ideas: [] });
  for (const st of result.stays) byCity.get(st.cityCode)?.stays.push(st);
  for (const i of result.ideas) byCity.get(i.cityCode)?.ideas.push(i);
  const flightsPerPerson = result.flights.reduce((n, f) => n + f.perPersonCad, 0);
  const { estimate } = result;
  return (
    <div className="space-y-4" data-testid="setup-result">
      <section className="rounded-2xl border border-line bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone="amber">Planned by {PLANNER_NAME[result.planner]}</Tag>
          {nights ? <Tag>{nights} nights</Tag> : null}
          {result.stops.length ? <Tag>{result.stops.length} stops</Tag> : null}
        </div>
        <p className="mt-3 text-[15px] leading-relaxed" data-testid="setup-summary">
          {result.summary}
        </p>
        {result.fellBack ? <p className="mt-2 text-xs text-ink-faint">The AI planner wasn&apos;t available this time, so I used my built-in rules. You can plan again later.</p> : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href={routeHref(tripId, result.routeId)} className="inline-flex h-10 items-center rounded-lg border border-accent bg-accent px-3.5 text-sm font-medium text-on-accent hover:bg-accent-hover">
            Open the route
          </Link>
          {result.ideas.length ? (
            <Link href={`/trips/${tripId}/swipe`} className="inline-flex h-10 items-center rounded-lg border border-line bg-card px-3.5 text-sm font-medium hover:border-ink-faint">
              Vote on {result.ideas.length} ideas
            </Link>
          ) : null}
          <Link href={`/trips/${tripId}#invite`} className="inline-flex h-10 items-center rounded-lg border border-line bg-card px-3.5 text-sm font-medium hover:border-ink-faint">
            Invite the group
          </Link>
        </div>
      </section>

      {result.stops.length ? (
        <Panel title="The route">
          <ol className="space-y-3" data-testid="setup-stops">
            {result.stops.map((s, i) => {
              const place = byCity.get(s.cityCode);
              return (
                <li key={s.stopId} className="flex gap-3">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-board font-mono text-xs text-amber">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-semibold">{s.cityName}</span>
                      <span className="text-sm text-ink-soft">
                        {s.nights} night{s.nights === 1 ? "" : "s"} · from {shortDate(s.arrive)}
                      </span>
                    </p>
                    {s.why ? <p className="text-sm text-ink-soft">{s.why}</p> : null}
                    {s.mustDos.length ? <p className="mt-1 text-xs font-medium text-accent-text">For: {s.mustDos.join(", ")}</p> : null}
                    {place?.stays.length ? (
                      <ul className="mt-1.5 space-y-1">
                        {place.stays.map((st) => (
                          <li key={st.areaId} className="rounded-lg bg-paper px-2.5 py-1.5 text-sm">
                            <span className="font-medium">Stay in {st.name}</span>
                            <span className="text-ink-soft"> · {st.why}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {place?.ideas.length ? (
                      <p className="mt-1.5 text-xs text-ink-soft">
                        Ideas: {place.ideas.slice(0, 4).map((x) => x.title).join(" · ")}
                        {place.ideas.length > 4 ? ` · and ${place.ideas.length - 4} more` : ""}
                      </p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
          {result.dropped.length ? <p className="mt-3 text-xs text-ink-soft">I couldn&apos;t fit {result.dropped.map((d) => d.cityName).join(", ")} into your dates. If you want them, add nights or swap a city on the route.</p> : null}
          {result.missedMustDos ? (
            result.missedMustDos.map((m, i) => (
              <p key={`${i}-${m.title}`} className="mt-2 text-xs text-warn" data-testid="setup-missed">
                Couldn&apos;t fit {m.title}: {m.why === "unknown-city" ? "I don't know that city yet" : "outside your dates"}.
              </p>
            ))
          ) : result.missed.length ? (
            <p className="mt-2 text-xs text-warn">Outside your dates: {result.missed.join(", ")}.</p>
          ) : null}
        </Panel>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        {result.flights.length ? (
          <Panel title="Flights (estimates)">
            <ul className="space-y-1.5 text-sm" data-testid="setup-flights">
              {result.flights.map((f, i) => (
                <li key={i} className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0">
                    {f.from} → {f.to}
                    <span className="text-xs text-ink-faint"> · {f.hours} h</span>
                  </span>
                  <span className="font-mono">{roughCad(f.perPersonCad)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 border-t border-line pt-2 text-xs text-ink-soft">
              About {roughCad(flightsPerPerson)} per person in {result.flights[0]?.cabin.toLowerCase()}
              {travellers > 1 ? `, ${roughCad(flightsPerPerson * travellers)} for the group` : ""}. Hours are door to door, airport time included. Real fares move a lot, so check the live price before you book.
            </p>
          </Panel>
        ) : null}
        <Panel title="Budget check">
          <p className="font-mono text-2xl font-semibold" data-testid="setup-estimate">
            {roughCad(estimate.perPerson)}
          </p>
          <p className="text-xs text-ink-soft">
            per person, likely {roughCad(estimate.low)} to {roughCad(estimate.high)}
            {estimate.travellers > 1 ? ` · about ${roughCad(estimate.group)} ${forGroup(estimate.travellers)}` : ""}
          </p>
          {estimate.budgetPerPerson ? (
            estimate.overBy ? (
              <p className="mt-2 rounded-lg bg-warn/10 px-2.5 py-1.5 text-sm text-warn">
                About {roughCad(estimate.overBy)} over the {cad(estimate.budgetPerPerson)} budget per person. Try fewer nights, a lower comfort level, or a cheaper city.
              </p>
            ) : (
              <p className="mt-2 rounded-lg bg-ok/10 px-2.5 py-1.5 text-sm text-ok">Within the {cad(estimate.budgetPerPerson)} budget per person.</p>
            )
          ) : (
            <p className="mt-2 text-xs text-ink-faint">No budget set yet. Add one on the route&apos;s cost panel and I&apos;ll check the plan against it.</p>
          )}
        </Panel>
      </div>

      {result.tips.length ? (
        <Panel title="Tips">
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {result.tips.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

/** The places from the link the trip started from (spec feature 5), added as ideas once setup has run. */
function SeedIdeas({ tripId, ready }: { tripId: string; ready: boolean }) {
  const qc = useQueryClient();
  const started = useRef(false);
  const add = useMutation({
    mutationFn: (ideas: PendingIdeas) => addSeedIdeas(tripId, ideas),
    onSuccess: () => refreshAfter(qc, { kind: "idea", tripId }),
  });
  const { mutate } = add;
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    const ideas = takePendingIdeas(tripId);
    if (ideas) mutate(ideas);
  }, [ready, tripId, mutate]);
  if (add.isIdle) return null;
  if (add.error) return <ErrorNote error={add.error} />;
  return (
    <p role="status" className="rounded-xl border border-line bg-card px-4 py-3 text-sm" data-testid="seed-ideas">
      {add.data ? (
        <>
          {seedIdeasLine(add.data)}{" "}
          <Link href={`/trips/${tripId}/inbox`} className="font-medium underline-offset-2 hover:underline">
            Open the inbox
          </Link>
        </>
      ) : (
        "Adding the places from your link as ideas…"
      )}
    </p>
  );
}

function Setup({ tripId }: { tripId: string }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const trip = useTrip(tripId);
  const isOwner = trip.data?.role === "owner";
  const run = useMutation({
    mutationFn: () => api<TripSetupResult>(`/trips/${tripId}/setup`, { method: "POST", body: {} }),
    onSuccess: () => {
      // The plan changed the route, its ideas and areas: anything already loaded (the menu loads the route) is stale.
      refreshAfter(qc, { kind: "setup", tripId });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.tripSetup(tripId) }),
  });
  const status = useTripSetup(tripId, run.isPending);
  const started = useRef(false);
  const state = status.data?.state;

  // A fresh trip from the quiz: start planning as soon as the page opens (once).
  useEffect(() => {
    if (state === "ready" && isOwner && !started.current) {
      started.current = true;
      run.mutate();
    }
  }, [state, isOwner, run]);

  const s = status.data;
  const working = run.isPending || state === "running" || (state === "ready" && isOwner);
  const name = trip.data?.trip.name ?? "Trip";
  // The run's first route, once it is on the trip: shown in place of the bare progress until the plan is done.
  const draft = s && working && s.state === "running" ? (s.draft ?? null) : null;
  return (
    <>
      <BoardHeader title={s?.state === "done" ? "Your first plan" : draft ? "Your first draft" : "Setting it up"} doc={["Trip setup", name]} width="max-w-3xl" />
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6">
        {status.isPending || trip.isPending ? <Spinner /> : null}
        {status.error ? <ErrorNote error={status.error} /> : null}
        {s && draft ? <Draft tripId={tripId} draft={draft} steps={s.steps} /> : s && working && s.state !== "done" ? <Working steps={s.steps} /> : null}
        {s?.state === "done" && s.result && !run.isPending ? <Result tripId={tripId} result={s.result} travellers={trip.data?.trip.travellers ?? 1} /> : null}
        {s?.state === "failed" && !run.isPending ? (
          <Panel title="That didn't work">
            <p className="text-sm text-ink-soft">{s.error ?? "I couldn't set this trip up."} Your trip and answers are saved.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {isOwner ? (
                <Button variant="primary" onClick={() => run.mutate()}>
                  Try again
                </Button>
              ) : null}
              {s.draft ? (
                <Link href={routeHref(tripId, s.draft.routeId)} className="inline-flex h-10 items-center rounded-lg border border-line px-3.5 text-sm font-medium hover:border-ink-faint">
                  Open the first draft
                </Link>
              ) : null}
              <Link href={`/trips/${tripId}`} className="inline-flex h-10 items-center rounded-lg border border-line px-3.5 text-sm font-medium hover:border-ink-faint">
                Open the trip
              </Link>
            </div>
          </Panel>
        ) : null}
        {s?.state === "ready" && !isOwner && trip.data ? <p className="text-sm text-ink-soft">The trip owner hasn&apos;t run the setup yet.</p> : null}
        {s?.state === "none" ? (
          <Panel title="Nothing to set up">
            <p className="text-sm text-ink-soft">This trip was made without the setup quiz, so I have no answers to plan from.</p>
            <Link href={`/trips/${tripId}`} className="mt-3 inline-flex text-sm font-medium underline">
              Back to the trip
            </Link>
          </Panel>
        ) : null}
        {run.error && !run.isPending ? <ErrorNote error={run.error} /> : null}
        <SeedIdeas tripId={tripId} ready={!run.isPending && (state === "done" || state === "failed" || state === "none")} />
        {s?.state === "done" && isOwner && !run.isPending ? (
          <p className="text-xs text-ink-faint">
            Want a different take?{" "}
            <button
              type="button"
              className="underline hover:text-ink"
              onClick={async () => {
                if (await confirm({ title: "Plan again?", body: "I'll put the new plan on a new route. This one stays as it is.", confirmLabel: "Plan again" })) run.mutate();
              }}
            >
              Plan again
            </button>{" "}
            and I&apos;ll draft it on a new route, so nothing here is lost.
          </p>
        ) : null}
      </main>
    </>
  );
}

export default function SetupPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Setup tripId={tripId} />
    </RequireAuth>
  );
}
