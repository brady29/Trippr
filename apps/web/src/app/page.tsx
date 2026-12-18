"use client";

import type { SeedResult, TripListItem } from "@gadaboo/contracts";
import { daysBetween, shortDate } from "@gadaboo/rules";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BoardHeader, Flaps, RequireAuth } from "@/components/shell";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/toast";
import { ActionMenu, Button, ErrorNote, Spinner, Tag } from "@/components/ui";
import { api, storage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { localToday } from "@/lib/local-date";
import { fetchedThisVisit } from "@/lib/persist";
import { forgetTrip, useRoute, useTrip, useTrips } from "@/lib/queries";
import { mapStops } from "@/lib/geo/stops";
import { NightMap } from "@/components/night-map";
import { NewTripWizard, START_TRIP_EVENT } from "@/components/new-trip";
import { Carousel } from "@/components/carousel";
import { PlusIcon } from "@/components/icons";
import { TasteNudge } from "@/components/taste-quiz";
import { FirstTripAutoPlan, FirstTripWelcome } from "@/components/first-trip";
import { tripTile } from "@/lib/routes";
import { loadSeed } from "@/lib/seed";
import { refreshAfter } from "@/lib/query-keys";
import { canAutoPlan, loadDraft, type SignupDraft } from "@/lib/signup-draft";

const today = () => localToday();
/** Set on this device once an account has had a trip, so an empty list later says "welcome back", not "first trip". */
const hadTripsKey = (userId: string) => `trippr.had-trips:${userId}`;

/** "Departs in 166 days", "Departs tomorrow", "Underway". */
function departure(startDate: string): { big: string; small: string } {
  const days = daysBetween(today(), startDate);
  if (days > 1) return { big: String(days), small: "days to go" };
  if (days === 1) return { big: "1", small: "day to go" };
  if (days === 0) return { big: "Today", small: "departs" };
  // The list only knows when a trip starts. Two months on it is over, not "on the road".
  if (days < -60) return { big: "Past", small: "trip" };
  return { big: "On", small: "the road" };
}

/**
 * The soonest trip as a night-flight map of its current route, with the countdown on flaps. The whole card opens the
 * trip; its route's line view there opens the 3D globe.
 */
function NextDeparture({
  trip,
  onDelete,
  deleting = false,
}: {
  trip: TripListItem;
  /** Owners can delete it from here: it has no trip card of its own. */
  onDelete?: (trip: TripListItem) => void;
  deleting?: boolean;
}) {
  const detail = useTrip(trip.id);
  const current = detail.data?.routes.find((r) => r.isCurrent) ?? detail.data?.routes[0];
  const view = useRoute(current?.id ?? "");
  const stops = view.data ? mapStops(view.data.stops) : [];
  const d = departure(trip.startDate);
  const cities = current?.cities ?? [];
  return (
    <div
      className="home-card home-card-wide home-card-lift group overflow-hidden border-board-3 bg-board"
      data-testid="next-departure"
    >
      {stops.length ? <NightMap stops={stops} className="h-full" label={`Map of ${trip.name}`} insetTop={30} insetBottom={86} /> : <div className="home-dots h-full" />}
      {/* The whole card is the trip's link; the menu sits above it. */}
      <Link
        href={`/trips/${trip.id}`}
        aria-label={`Open ${trip.name}`}
        className="absolute inset-0 z-[1] rounded-[20px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky"
        data-testid="open-trip"
      />
      <div className="pointer-events-none absolute inset-x-4 top-3.5 z-[2] flex items-center justify-between">
        <span className="text-xs text-amber-soft/75">
          <span className="blink mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle" />
          Next departure
        </span>
        {onDelete ? (
          // Above the card's link, so opening the menu doesn't open the trip.
          <div className="pointer-events-auto relative z-[3] -mr-1.5" data-testid="trip-row-menu">
            <ActionMenu
              onBoard
              label={`${trip.name} options`}
              actions={[{ label: deleting ? "Deleting…" : "Delete trip", danger: true, disabled: deleting, onSelect: () => onDelete(trip) }]}
            />
          </div>
        ) : null}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] flex items-end justify-between gap-3 bg-gradient-to-t from-board via-board/85 to-transparent px-5 pb-4 pt-16">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-2xl font-semibold text-white underline-offset-4 group-hover:underline">{trip.name}</span>
            {/* It has no trip card of its own, so its role shows here. */}
            <span className="shrink-0 rounded-full border border-white/20 px-2 py-0.5 text-[11px] font-medium text-white/80">{trip.role}</span>
          </div>
          <div className="mt-1 truncate font-mono text-[11px] text-amber-soft/80">
            {shortDate(trip.startDate)}
            {cities.length ? ` · ${cities[0]} → ${cities.at(-1)}` : trip.homeCity ? ` from ${trip.homeCity}` : ""}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-xl leading-none sm:text-2xl">
            <Flaps text={d.big} />
          </div>
          <div className="mt-1 text-xs text-amber-soft/70">{d.small}</div>
        </div>
      </div>
    </div>
  );
}

/** One trip on the carousel: its tile on the board up top, then its dates and the countdown, torn along a perforation. */
function TripCard({
  trip,
  onDelete,
  deleting = false,
}: {
  trip: TripListItem;
  onDelete?: (trip: TripListItem) => void;
  deleting?: boolean;
}) {
  const d = departure(trip.startDate);
  return (
    <article className="home-card home-card-lift group flex flex-col overflow-hidden" data-testid="trip-row">
      <div className="home-dots relative flex h-36 shrink-0 flex-col justify-between rounded-t-[19px] bg-board px-4 pb-4 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-amber-soft/75">{trip.role === "owner" ? "Your trip" : trip.role}</span>
          {onDelete ? (
            <div className="relative z-10 -mr-1.5" data-testid="trip-row-menu">
              <ActionMenu
                onBoard
                label={`${trip.name} options`}
                actions={[{ label: deleting ? "Deleting…" : "Delete trip", danger: true, disabled: deleting, onSelect: () => onDelete(trip) }]}
              />
            </div>
          ) : (
            <span className="h-8" aria-hidden />
          )}
        </div>
        <span className="text-xl" aria-hidden>
          <Flaps text={tripTile(trip.name)} />
        </span>
      </div>
      {/* The perforation between the stub and the ticket, with a notch punched at each end. */}
      <div className="relative h-0 border-t-2 border-dashed border-line" aria-hidden>
        <span className="absolute -left-2.5 -top-2.5 h-5 w-5 rounded-full border border-line bg-paper" />
        <span className="absolute -right-2.5 -top-2.5 h-5 w-5 rounded-full border border-line bg-paper" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-4 pt-4">
        <div className="flex items-center gap-2">
          {/* The name is the link, stretched over the whole card; the menu sits above it. */}
          <Link
            href={`/trips/${trip.id}`}
            className="static truncate text-lg font-semibold after:absolute after:inset-0 after:z-[1] after:rounded-[20px] group-hover:underline focus-visible:outline-none! focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-sky"
          >
            {trip.name}
          </Link>
          <Tag tone={trip.role === "owner" ? "dark" : "plain"}>{trip.role}</Tag>
        </div>
        <div className="mt-1 font-mono text-xs text-ink-soft">
          Departs {shortDate(trip.startDate)}
          {trip.homeCity ? ` from ${trip.homeCity}` : ""}
        </div>
        <div className="mt-0.5 font-mono text-xs text-ink-faint">
          {trip.routeCount} route{trip.routeCount === 1 ? "" : "s"}
        </div>
        <div className="mt-auto flex items-end justify-between">
          <div>
            <div className="font-mono text-3xl font-semibold leading-none">{d.big}</div>
            <div className="mt-1.5 text-xs text-ink-faint">{d.small}</div>
          </div>
          <span className="text-lg text-ink-faint transition group-hover:translate-x-0.5 group-hover:text-accent-text" aria-hidden>
            →
          </span>
        </div>
      </div>
    </article>
  );
}

/** The last card: opens the new-trip form below the carousel. */
function NewTripCard() {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(START_TRIP_EVENT))}
      aria-label="Plan a new trip"
      className="home-card home-card-lift group flex flex-col items-center justify-center gap-4 border-2 border-dashed bg-transparent! p-6 text-center shadow-none! hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky"
      data-testid="new-trip-card"
    >
      <span className="grid h-14 w-14 place-items-center rounded-full bg-accent text-on-accent shadow-[var(--lift)] transition group-hover:scale-105">
        <PlusIcon width={26} height={26} />
      </span>
      <span>
        <span className="block text-lg font-semibold">Plan a new trip</span>
        <span className="mt-1 block text-sm text-ink-soft">Tell me where and when, and I&apos;ll sketch the route.</span>
      </span>
    </button>
  );
}

function TripRow({
  trip,
  index = 0,
  onDelete,
  deleting = false,
}: {
  trip: TripListItem;
  index?: number;
  onDelete?: (trip: TripListItem) => void;
  /** Its delete is on the way: the menu can't send another. */
  deleting?: boolean;
}) {
  const d = departure(trip.startDate);
  const archived = Boolean(trip.archivedAt);
  return (
    // The rows come in one after another, after the next departure above them has landed.
    <li className="stagger" style={{ ["--i" as string]: index + 2 }}>
      {/* The trip's name is the link, stretched over the whole ticket; the "⋯" menu sits above it in its own stub. */}
      <div
        // An archived trip is dimmed, except while its "⋯" menu has the focus: a dimmed ticket is a stacking context, and
        // the menu would open faded and underneath the next row.
        className={`ticket group grid grid-cols-[minmax(0,1fr)_auto_auto] items-stretch hover:border-ink-faint sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] ${archived ? "opacity-75 focus-within:opacity-100" : ""}`}
        data-testid="trip-row"
        data-archived={archived || undefined}
      >
        <div className="hidden place-items-center border-r-2 border-dashed border-line px-4 sm:grid">
          <span className="text-base" aria-hidden>
            <Flaps text={tripTile(trip.name)} />
          </span>
        </div>
        <div className="min-w-0 px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Focused from the keyboard, the ring goes round the whole ticket (the stretched part), not just the name. */}
            <Link
              href={`/trips/${trip.id}`}
              className="static truncate text-lg font-semibold after:absolute after:inset-0 after:z-[1] after:rounded-[14px] group-hover:underline focus-visible:outline-none! focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-sky"
            >
              {trip.name}
            </Link>
            <Tag tone={trip.role === "owner" ? "dark" : "plain"}>{trip.role}</Tag>
          </div>
          <div className="mt-0.5 font-mono text-xs text-ink-soft">
            Departs {shortDate(trip.startDate)}
            {trip.homeCity ? ` from ${trip.homeCity}` : ""} · {trip.routeCount} route{trip.routeCount === 1 ? "" : "s"}
          </div>
        </div>
        <div className="flex flex-col items-end justify-center border-l-2 border-dashed border-line px-4 py-3 text-right">
          {archived ? (
            <span className="text-xs text-ink-faint">Archived</span>
          ) : (
            <>
              <span className="font-mono text-2xl font-semibold leading-none">{d.big}</span>
              <span className="mt-1 text-xs text-ink-faint">{d.small}</span>
            </>
          )}
        </div>
        {onDelete ? (
          <div className="relative z-10 grid place-items-center pr-1.5" data-testid="trip-row-menu">
            <ActionMenu
              label={`${trip.name} options`}
              actions={[{ label: deleting ? "Deleting…" : "Delete trip", danger: true, disabled: deleting, onSelect: () => onDelete(trip) }]}
            />
          </div>
        ) : (
          // The same width as the menu's stub, so every row's countdown lines up. Not on a phone, where the trip's
          // name needs the room more than the countdowns need lining up.
          <div className="hidden w-[2.625rem] sm:block" aria-hidden />
        )}
      </div>
    </li>
  );
}

/**
 * Deleting a trip from My trips, for its owners. It asks first, by name, because it can't be undone: the routes,
 * tickets, ideas and what everyone owes all go, for everyone on the trip.
 */
function useDeleteTrip() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  // Trips whose delete is on the way, so a second click doesn't send another (which would only fail: it's gone).
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  const mark = (id: string, on: boolean) =>
    setDeleting((was) => {
      const next = new Set(was);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const remove = useMutation({
    mutationFn: (trip: TripListItem) => api(`/trips/${trip.id}`, { method: "DELETE" }),
    onMutate: (trip) => mark(trip.id, true),
    onSettled: (_data, _error, trip) => mark(trip.id, false),
    onSuccess: (_data, trip) => {
      forgetTrip(qc, trip.id);
      refreshAfter(qc, { kind: "tripList" });
      toast(`${trip.name} is deleted.`, "ok");
    },
    onError: (e: unknown) => toast(e instanceof Error ? e.message : "That trip wasn't deleted", "error"),
  });
  const ask = async (trip: TripListItem) => {
    if (deleting.has(trip.id)) return;
    const yes = await confirm({
      title: `Delete ${trip.name}?`,
      body: (
        <>
          <p>
            Its routes, tickets, hotels, ideas, expenses and to-dos are deleted for everyone on the trip. This can&apos;t be undone.
          </p>
          {trip.archivedAt ? null : <p>To put it away and keep everything, archive it from the trip&apos;s page instead.</p>}
        </>
      ),
      confirmLabel: "Delete trip",
      danger: true,
    });
    if (yes) remove.mutate(trip);
  };
  return { ask, deleting };
}

function Trips() {
  const { me, canCreateAccount, signOut } = useAuth();
  const trips = useTrips();
  const qc = useQueryClient();
  const deleteTrip = useDeleteTrip();
  // Only an owner can delete a trip (the demo account can't change anything, and the demo's own trip has to stay).
  const canDelete = (t: TripListItem) => (t.role === "owner" && !t.demo && !me?.isDemo ? deleteTrip.ask : undefined);
  const all = [...(trips.data ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate));
  // Trips an owner put away sit in their own folded list, out of the way and still there.
  const list = all.filter((t) => !t.archivedAt);
  const archived = all.filter((t) => t.archivedAt);
  const empty = trips.data?.length === 0;
  // The big first-trip welcome only once the API itself says there are no trips; an empty list from the device's
  // offline copy gets the small note, so someone with trips doesn't see "let's plan your first trip" flash past.
  const firstVisit = empty && !me?.isDemo && fetchedThisVisit(trips.dataUpdatedAt);
  const userId = me?.id;
  const hasTrips = Boolean(trips.data?.length);
  useEffect(() => {
    if (userId && hasTrips) storage.set(hadTripsKey(userId), "1");
  }, [userId, hasTrips]);
  const returning = userId ? storage.get(hadTripsKey(userId)) === "1" : false;
  // The soonest trip not long past (a trip that started recently may still be under way).
  const next = list.find((t) => daysBetween(today(), t.startDate) > -60) ?? list.at(-1);
  // Back from "Start from a link or a screenshot" (/?seed=1): the wizard opens with what Gadaboo read.
  const [seed, setSeed] = useState<SeedResult | null>(null);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("seed") !== "1") return;
    setSeed(loadSeed());
    window.history.replaceState(null, "", "/");
  }, []);
  // Signed up from the welcome page: what they answered there (where they are based, where to, when, how many)
  // waits on this device, and the trip form opens with it.
  const [draft, setDraft] = useState<SignupDraft | null>(null);
  useEffect(() => setDraft(loadDraft()), []);
  // When those answers are enough to plan from (somewhere to go, and a start still ahead or none given, which is
  // pencilled in), a brand-new account doesn't get the form at all: the first trip is made from them and the planner
  // agent starts on it. Guests too ("Plan a trip" after answering): the banner offers them an account to keep it.
  // Only on a first visit the API itself confirmed (not an offline copy of an empty list), and never for the demo.
  // Once it starts, the answers move from `draft` to `autoPlan`: the form below never gets them while the trip is
  // being made, even after the refreshed list (now with that trip) arrives before the setup page opens.
  const [autoPlan, setAutoPlan] = useState<SignupDraft | null>(null);
  const [autoFailed, setAutoFailed] = useState(false);
  const autoPlanNow = firstVisit && !seed && !autoFailed && !autoPlan && canAutoPlan(draft, today());
  useEffect(() => {
    if (!autoPlanNow || !draft) return;
    setAutoPlan(draft);
    setDraft(null);
  }, [autoPlanNow, draft]);
  const autoPlanFailed = useCallback((kept: SignupDraft) => {
    setAutoPlan(null);
    setDraft(kept);
    setAutoFailed(true);
  }, []);
  // Another tab took the answers and is making the trip: this one shows the list, which the refresh fills in.
  const autoPlanTaken = useCallback(() => {
    setAutoPlan(null);
    refreshAfter(qc, { kind: "tripList" });
  }, [qc]);
  return (
    <>
      <BoardHeader title="My trips" width="max-w-6xl" meta={<span className="text-amber-soft/80">Signed in as {me?.name}</span>} />
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        {trips.isPending ? <Spinner /> : null}
        {trips.error ? <ErrorNote error={trips.error} /> : null}
        {me?.isDemo ? (
          <div className="rounded-2xl border border-mark/60 bg-mark/10 px-4 py-3 text-sm" data-testid="demo-banner">
            <p className="font-semibold">You&apos;re looking around the demo</p>
            <p className="mt-0.5 text-ink-soft">
              This sample trip is read-only, so open it, vote on the ideas and look around.
              {canCreateAccount ? " When you're ready to plan your own, make a free account." : " This copy of Gadaboo doesn't take new accounts."}{" "}
              <Link href="/guide" className="font-medium text-accent-text underline-offset-2 hover:underline">
                How Gadaboo works
              </Link>
            </p>
            {/* Leaving the demo signs it out, which brings back the welcome and its sign-up steps. */}
            {canCreateAccount ? (
              <Button variant="primary" size="sm" className="mt-2.5" onClick={() => void signOut()} data-testid="demo-make-account">
                Make my own account
              </Button>
            ) : null}
          </div>
        ) : null}
        {autoPlan ? <FirstTripAutoPlan draft={autoPlan} onFailed={autoPlanFailed} onTaken={autoPlanTaken} /> : null}
        {firstVisit && !autoPlan && !autoPlanNow ? <FirstTripWelcome name={me?.name} returning={returning} /> : null}
        {autoFailed ? (
          <p className="rounded-2xl border border-warn/40 bg-card px-4 py-3 text-sm" role="alert" data-testid="first-trip-autoplan-failed">
            I couldn&apos;t make your trip just now. Your answers are filled in below: check them and make the trip from the last step.
          </p>
        ) : null}
        {empty && !firstVisit ? (
          <div className="rounded-2xl border border-dashed border-line bg-card px-5 py-8 text-center">
            <p className="font-semibold">No trips yet</p>
            <p className="mt-1 text-sm text-ink-soft">Tell me about your first one below, or open an invite link a friend sent you.</p>
            <p className="mt-2 text-sm">
              New to Gadaboo?{" "}
              <Link href="/guide" className="font-medium text-accent-text underline-offset-2 hover:underline">
                Read the three-minute guide
              </Link>
            </p>
          </div>
        ) : null}
        {/* The setup cards don't wait for the trips: they still show while the list loads, or if it fails. */}
        <>
          {trips.data ? (
            <div className="flex items-baseline justify-between px-1 text-xs text-ink-faint">
              <span>On the board</span>
              {list.length > 1 ? <span>Soonest first</span> : null}
            </div>
          ) : null}
          <Carousel label="Your trips">
            {/* After signing up: the taste quiz, once (guests get it when they set up their first trip). */}
            {!me?.isDemo && !me?.guest ? <TasteNudge layout="card" /> : null}
            {next ? <NextDeparture trip={next} onDelete={canDelete(next)} deleting={deleteTrip.deleting.has(next.id)} /> : null}
            {/* The next departure is the map card; every other trip gets a card of its own. */}
            {list
              .filter((t) => t.id !== next?.id)
              .map((t) => (
                <TripCard key={t.id} trip={t} onDelete={canDelete(t)} deleting={deleteTrip.deleting.has(t.id)} />
              ))}
            {/* The form it opens is only there once the trips are. */}
            {!me?.isDemo && trips.data ? <NewTripCard /> : null}
          </Carousel>
        </>
        {trips.data && !list.length && archived.length ? (
          <p className="rounded-2xl border border-dashed border-line bg-card px-5 py-6 text-center text-sm text-ink-soft">
            Nothing on the go right now. Plan a new trip below, or bring one back from the archive.
          </p>
        ) : null}
        {archived.length ? (
          <details className="group" data-testid="archived-trips">
            <summary className="cursor-pointer px-1 text-xs text-ink-faint hover:text-ink">
              Archived · {archived.length}
            </summary>
            <ul className="mt-2.5 space-y-2.5">
              {archived.map((t) => (
                <TripRow key={t.id} trip={t} onDelete={canDelete(t)} deleting={deleteTrip.deleting.has(t.id)} />
              ))}
            </ul>
          </details>
        ) : null}
        {!me?.isDemo && trips.data && !autoPlan && !autoPlanNow ? (
          <div className="mx-auto max-w-3xl empty:hidden">
            <NewTripWizard startOpen={empty || Boolean(seed)} seed={seed} draft={draft} launcher={false} />
          </div>
        ) : null}
      </main>
    </>
  );
}

export default function Home() {
  return (
    <RequireAuth>
      <Trips />
    </RequireAuth>
  );
}
