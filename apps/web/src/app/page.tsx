"use client";

import type { TripListItem } from "@trippr/contracts";
import { daysBetween, shortDate } from "@trippr/rules";
import Link from "next/link";
import { BoardHeader, Flaps, RequireAuth } from "@/components/shell";
import { ErrorNote, Spinner, Tag } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { useRoute, useTrip, useTrips } from "@/lib/queries";
import { mapStops } from "@/lib/geo/stops";
import { NightMap } from "@/components/night-map";
import { NewTripWizard } from "@/components/new-trip";
import { tripTile } from "@/lib/routes";

const today = () => new Date().toLocaleDateString("en-CA");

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

/** The soonest trip as a night-flight map of its current route, with the countdown on flaps. */
function NextDeparture({ trip }: { trip: TripListItem }) {
  const detail = useTrip(trip.id);
  const current = detail.data?.routes.find((r) => r.isCurrent) ?? detail.data?.routes[0];
  const view = useRoute(current?.id ?? "");
  const stops = view.data ? mapStops(view.data.stops) : [];
  const d = departure(trip.startDate);
  return (
    <Link href={`/trips/${trip.id}`} className="stagger group block overflow-hidden rounded-2xl shadow-[0_24px_50px_-30px_rgb(0_0_0/0.7)]" data-testid="next-departure">
      {stops.length ? (
        <NightMap stops={stops} className="h-72 sm:h-80" label={`Map of ${trip.name}`} insetTop={22} insetBottom={56}>
          <Overlay trip={trip} d={d} cities={current?.cities ?? []} />
        </NightMap>
      ) : (
        <div className="relative h-72 bg-board sm:h-80">
          <Overlay trip={trip} d={d} cities={current?.cities ?? []} />
        </div>
      )}
    </Link>
  );
}

function Overlay({ trip, d, cities }: { trip: TripListItem; d: { big: string; small: string }; cities: string[] }) {
  return (
    <>
      <div className="pointer-events-none absolute left-4 top-3 font-mono text-[10px] uppercase tracking-[0.25em] text-amber-soft/75">
        <span className="blink mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[#ff2a6d] align-middle" />
        Next departure
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/80 via-black/50 to-transparent px-4 pb-3.5 pt-14">
        <div className="min-w-0">
          <div className="truncate text-xl font-semibold text-white group-hover:underline sm:text-2xl">{trip.name}</div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-amber-soft/80">
            {shortDate(trip.startDate)}
            {cities.length ? ` · ${cities[0]} → ${cities.at(-1)}` : trip.homeCity ? ` from ${trip.homeCity}` : ""}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-xl leading-none sm:text-2xl">
            <Flaps text={d.big} />
          </div>
          <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.2em] text-amber-soft/70">{d.small}</div>
        </div>
      </div>
    </>
  );
}

function TripRow({ trip, index = 0 }: { trip: TripListItem; index?: number }) {
  const d = departure(trip.startDate);
  const archived = Boolean(trip.archivedAt);
  return (
    // The rows come in one after another, after the next departure above them has landed.
    <li className="stagger" style={{ ["--i" as string]: index + 2 }}>
      <Link
        href={`/trips/${trip.id}`}
        className={`ticket group grid grid-cols-[minmax(0,1fr)_auto] items-stretch hover:border-ink-faint sm:grid-cols-[auto_minmax(0,1fr)_auto] ${archived ? "opacity-75" : ""}`}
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
            <span className="truncate text-lg font-semibold group-hover:underline">{trip.name}</span>
            <Tag tone={trip.role === "owner" ? "dark" : "plain"}>{trip.role}</Tag>
          </div>
          <div className="mt-0.5 font-mono text-xs text-ink-soft">
            Departs {shortDate(trip.startDate)}
            {trip.homeCity ? ` from ${trip.homeCity}` : ""} · {trip.routeCount} route{trip.routeCount === 1 ? "" : "s"}
          </div>
        </div>
        <div className="flex flex-col items-end justify-center border-l-2 border-dashed border-line px-4 py-3 text-right">
          {archived ? (
            <span className="text-[10px] uppercase tracking-[0.16em] text-ink-faint">Archived</span>
          ) : (
            <>
              <span className="font-mono text-2xl font-semibold leading-none">{d.big}</span>
              <span className="mt-1 text-[10px] uppercase tracking-[0.16em] text-ink-faint">{d.small}</span>
            </>
          )}
        </div>
      </Link>
    </li>
  );
}

function Trips() {
  const { me } = useAuth();
  const trips = useTrips();
  const all = [...(trips.data ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate));
  // Trips an owner put away sit in their own folded list, out of the way and still there.
  const list = all.filter((t) => !t.archivedAt);
  const archived = all.filter((t) => t.archivedAt);
  const empty = trips.data?.length === 0;
  // The soonest trip not long past (a trip that started recently may still be under way).
  const next = list.find((t) => daysBetween(today(), t.startDate) > -60) ?? list.at(-1);
  return (
    <>
      <BoardHeader eyebrow="Departures" title="My trips" width="max-w-3xl" meta={<span className="text-amber-soft/80">Signed in as {me?.name}</span>} />
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
        {trips.isPending ? <Spinner /> : null}
        {trips.error ? <ErrorNote error={trips.error} /> : null}
        {me?.isDemo ? (
          <div className="rounded-2xl border border-mark/60 bg-mark/10 px-4 py-3 text-sm" data-testid="demo-banner">
            <p className="font-semibold">You&apos;re looking around the demo</p>
            <p className="mt-0.5 text-ink-soft">
              This sample trip is read-only, so open it, swipe through the ideas and look around. When you&apos;re ready to plan your own, sign out from
              the menu at the bottom left and sign in.{" "}
              <Link href="/guide" className="font-medium text-accent-text underline-offset-2 hover:underline">
                How Trippr works
              </Link>
            </p>
          </div>
        ) : null}
        {empty ? (
          <div className="rounded-2xl border border-dashed border-line bg-card px-5 py-8 text-center">
            <p className="font-semibold">No trips yet</p>
            <p className="mt-1 text-sm text-ink-soft">Tell me about your first one below, or open an invite link a friend sent you.</p>
            <p className="mt-2 text-sm">
              New to Trippr?{" "}
              <Link href="/guide" className="font-medium text-accent-text underline-offset-2 hover:underline">
                Read the three-minute guide
              </Link>
            </p>
          </div>
        ) : null}
        {next ? <NextDeparture trip={next} /> : null}
        {list.length ? (
          <section aria-label="Your trips" className="space-y-2.5">
            {/* Says the order and nothing more (an arrow here read as a sort menu, and there isn't one); a list of
                one has no order to say. */}
            {list.length > 1 ? (
              <div className="flex items-center justify-between px-1 text-[10px] uppercase tracking-[0.18em] text-ink-faint">
                <span>Trip</span>
                <span>Soonest first</span>
              </div>
            ) : null}
            <ul className="space-y-2.5">
              {list.map((t, i) => (
                <TripRow key={t.id} trip={t} index={i} />
              ))}
            </ul>
          </section>
        ) : null}
        {trips.data && !list.length && archived.length ? (
          <p className="rounded-2xl border border-dashed border-line bg-card px-5 py-6 text-center text-sm text-ink-soft">
            Nothing on the go right now. Plan a new trip below, or bring one back from the archive.
          </p>
        ) : null}
        {archived.length ? (
          <details className="group" data-testid="archived-trips">
            <summary className="cursor-pointer px-1 text-[10px] uppercase tracking-[0.18em] text-ink-faint hover:text-ink">
              Archived · {archived.length}
            </summary>
            <ul className="mt-2.5 space-y-2.5">
              {archived.map((t) => (
                <TripRow key={t.id} trip={t} />
              ))}
            </ul>
          </details>
        ) : null}
        {!me?.isDemo && trips.data ? <NewTripWizard startOpen={empty} /> : null}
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
