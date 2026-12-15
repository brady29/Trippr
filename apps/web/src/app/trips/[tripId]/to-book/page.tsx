"use client";

import { homeFlightLinks, hotelLinks, shortDate, travelLinks, type LinkMode } from "@gadaboo/rules";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { BookingLinks } from "@/components/booking-links";
import { BookingsRoutePicker, SectionHeading, money, thingsToBook, useBookings } from "@/components/bookings-shared";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { ErrorNote, Spinner } from "@/components/ui";
import { cad, nearbyFareNote, useTripFlightPrices } from "@/lib/flights";
import { useTrip } from "@/lib/queries";
import { routeHref } from "@/lib/routes";

/** What is still to book on a route: each stop missing its transport or hotel, with search links filled in. */
function ToBook({ tripId }: { tripId: string }) {
  const routeId = useSearchParams().get("route");
  const q = useBookings(tripId, routeId);
  const b = q.data;
  const trip = useTrip(tripId);
  // Latest flight fares are tracked for the current route only.
  const fares = useTripFlightPrices(tripId).data;
  const fareFor = (stopId: string) => (b?.route.isCurrent && fares?.enabled ? fares.items.find((i) => i.stopId === stopId && i.latestCad != null) : undefined);
  const stopCount = trip.data?.routes.find((r) => r.id === b?.route.id)?.stopCount;
  const ready = stopCount != null && b ? stopCount - b.toBook.length : null;
  const pct = stopCount && ready != null ? Math.round((ready / stopCount) * 100) : 0;
  const left = b ? thingsToBook(b).things : 0;

  return (
    <>
      <BoardHeader
        eyebrow={`${b?.trip.name ?? "Trip"} · bookings`}
        title="To book"
        doc={["To book", b?.trip.name]}
        width="max-w-5xl"
        meta={
          b ? (
            <>
              <BoardStat label="Still to book" value={left} />
              {ready != null && stopCount ? <BoardStat label="Stops fully booked" value={`${ready} of ${stopCount}`} /> : null}
            </>
          ) : null
        }
        actions={b ? <BookingsRoutePicker tripId={tripId} page="to-book" b={b} /> : null}
      />
      <main className="mx-auto max-w-5xl space-y-7 px-4 py-5 sm:px-6">
        {q.isPending ? <Spinner /> : null}
        {q.error ? <ErrorNote error={q.error} /> : null}
        {b ? (
          <>
            {/* Progress first: how much of the route is sorted. */}
            <section className="ticket p-4 sm:p-5" aria-label="Booking progress" data-testid="booking-progress">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-faint">{b.route.name}</div>
                  <p className="mt-1 text-lg font-semibold">
                    {stopCount === 0
                      ? "No stops on this route yet"
                      : b.toBook.length === 0
                      ? "Every stop is booked"
                      : ready != null
                        ? `${ready} of ${stopCount} stops fully booked`
                        : `${b.toBook.length} stop${b.toBook.length === 1 ? "" : "s"} still to book`}
                  </p>
                </div>
                <dl className="flex gap-5 font-mono text-sm">
                  <div>
                    <dt className="text-[10px] uppercase tracking-[0.16em] text-ink-faint">Booked, per person</dt>
                    <dd className="font-semibold">{money(b.totals.bookedPerPersonCad)}</dd>
                  </div>
                  {b.pending.length ? (
                    <div>
                      <dt className="text-[10px] uppercase tracking-[0.16em] text-ink-faint">Picked pp</dt>
                      <dd className="font-semibold">{money(b.totals.pendingPerPersonCad)}</dd>
                    </div>
                  ) : null}
                </dl>
              </div>
              {stopCount ? (
                <div
                  className="mt-3 h-2 overflow-hidden rounded-full bg-paper-2"
                  role="meter"
                  aria-label="Stops fully booked"
                  aria-valuemin={0}
                  aria-valuemax={stopCount}
                  aria-valuenow={ready ?? 0}
                >
                  <div className="h-full rounded-full bg-ok" style={{ width: `${pct}%` }} />
                </div>
              ) : null}
              <p className="mt-3 text-xs text-ink-soft">
                Anything you&apos;ve already booked or picked is on{" "}
                <Link href={`/trips/${tripId}/bookings${routeId ? `?route=${encodeURIComponent(routeId)}` : ""}`} className="font-medium text-sky hover:underline">
                  Booked
                </Link>
                .
              </p>
            </section>

            <section aria-labelledby="to-book-heading">
              <SectionHeading note={b.toBook.length ? "I've filled in your dates and group size on each search link" : undefined}>
                <span id="to-book-heading">
                  Still to book · {left} {left === 1 ? "thing" : "things"}
                  {b.toBook.length ? ` across ${b.toBook.length} stop${b.toBook.length === 1 ? "" : "s"}` : ""}
                </span>
              </SectionHeading>
              {b.homeToBook ? (
                <div className="mb-3 rounded-2xl border border-line bg-card p-4" data-testid="home-to-book">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="grid h-7 w-7 place-items-center rounded-md bg-board font-mono text-xs font-semibold text-amber">⌂</span>
                    <Link href={`${routeHref(tripId, b.route.id)}#home-card`} className="font-semibold hover:underline">
                      Getting home
                    </Link>
                    <span className="font-mono text-xs text-ink-soft">
                      leave {b.homeToBook.fromCity.name} {shortDate(b.homeToBook.date)}
                    </span>
                    <span className="ml-auto rounded-full bg-warn/15 px-2 py-0.5 text-[11px] font-medium text-warn">Flight home</span>
                  </div>
                  <p className="mt-2 text-xs text-ink-soft">Once your flight home is booked, the home date is fixed, and the route builder keeps the last stretch of the trip the right length.</p>
                  {b.homeToBook.toCity ? (
                    <BookingLinks className="mt-1.5" label="Search:" links={homeFlightLinks(b.homeToBook.fromCity, b.homeToBook.toCity, b.homeToBook.date, b.trip.travellers)} />
                  ) : (
                    <p className="mt-1 text-xs text-ink-faint">Set the trip&apos;s home city and I&apos;ll fill in search links for you.</p>
                  )}
                </div>
              ) : null}
              {b.toBook.length === 0 ? (
                <p className="rounded-2xl border border-line bg-card px-4 py-5 text-sm text-ok">Every stop has its transport and hotel booked.</p>
              ) : (
                <ul className="space-y-3" data-testid="to-book">
                  {b.toBook.map((t) => {
                    const fare = fareFor(t.stopId);
                    return (
                      <li key={t.stopId} className="rounded-2xl border border-line bg-card p-4">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          <span className="grid h-7 w-7 place-items-center rounded-md bg-board font-mono text-xs font-semibold text-amber">{t.stopOrder + 1}</span>
                          <Link href={routeHref(tripId, b.route.id, `stop-${t.stopId}`)} className="font-semibold hover:underline">
                            {t.cityName}
                          </Link>
                          <span className="font-mono text-xs text-ink-soft">
                            {shortDate(t.arrive)} → {shortDate(t.depart)}
                          </span>
                          <span className="ml-auto flex gap-1.5">
                            {t.needsTransport ? <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[11px] font-medium text-warn">Transport</span> : null}
                            {t.needsStay ? <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[11px] font-medium text-warn">Hotel</span> : null}
                          </span>
                        </div>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          {t.needsTransport ? (
                            <div className="rounded-xl bg-paper p-3">
                              <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-faint">
                                Getting there{t.fromCity ? ` from ${t.fromCity.name}` : ""}
                              </div>
                              {fare ? (
                                <p className="mt-1 text-[11px] text-ink-soft" data-testid="to-book-fare">
                                  Latest fare {cad(fare.latestCad)} per person ({fares!.sample ? "sample data, " : ""}
                                  {fare.origin} to {fare.destination}, as of {shortDate(fare.asOf!)}). {nearbyFareNote(fare)} An estimate; check the airline.
                                </p>
                              ) : null}
                              {t.fromCity ? (
                                <BookingLinks
                                  className="mt-1.5"
                                  label="Search:"
                                  links={travelLinks(t.arriveMode as LinkMode, t.fromCity, { code: t.cityCode, name: t.cityName, countryIso: t.countryIso }, t.arrive, b.trip.travellers)}
                                />
                              ) : (
                                <p className="mt-1 text-xs text-ink-soft">This is your first stop, so book the way here from home.</p>
                              )}
                            </div>
                          ) : null}
                          {t.needsStay ? (
                            <div className="rounded-xl bg-paper p-3">
                              <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-faint">Where to sleep in {t.cityName}</div>
                              <BookingLinks
                                className="mt-1.5"
                                label="Hotels:"
                                links={hotelLinks({ code: t.cityCode, name: t.cityName, countryIso: t.countryIso }, t.arrive, t.depart, b.trip.travellers)}
                              />
                            </div>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </main>
    </>
  );
}

export default function ToBookPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <ToBook tripId={tripId} />
      </Suspense>
    </RequireAuth>
  );
}
