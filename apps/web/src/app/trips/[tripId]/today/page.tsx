"use client";

import type { BookingsResult } from "@gadaboo/contracts";
import { buildItinerary, dayDate, dayPlaceName, daysBetween } from "@gadaboo/rules";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, type ReactNode } from "react";
import { ModeIcon } from "@/components/icons";
import { MapsLink } from "@/components/maps-link";
import { NearYouNow } from "@/components/near-you-now";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { Button, ButtonLink, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cameraHref } from "@/lib/camera";
import { useAuth } from "@/lib/auth";
import { useRoute, useTrip } from "@/lib/queries";
import { routeHref } from "@/lib/routes";
import { clock, legDuration, todayPlan } from "@/lib/today";

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const MODE: Record<string, string> = { flight: "Flight", hsr: "High-speed train", train: "Train", road: "Road", boat: "Boat", maglev: "Maglev" };

function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="ticket p-4 sm:p-5" aria-label={title} data-testid={testId}>
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Today({ tripId }: { tripId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const ready = useAuth().status === "signedIn";
  const trip = useTrip(tripId);
  const current = trip.data?.routes.find((r) => r.isCurrent) ?? trip.data?.routes[0];
  const route = useRoute(current?.id ?? "");
  // Shares the Bookings page's cached answer (and its offline copy): booking references and seats for editors.
  const bookings = useQuery({
    queryKey: ["bookings", tripId, "current"],
    queryFn: () => api<BookingsResult>(`/trips/${tripId}/bookings`),
    enabled: ready,
  });
  const refs = useMemo(
    () => new Map((bookings.data?.booked ?? []).flatMap((b) => (b.kind === "leg" ? [[b.id, { bookingRef: b.bookingRef, seat: b.seat }] as const] : []))),
    [bookings.data],
  );
  const itinerary = useMemo(() => (route.data ? buildItinerary(route.data.stops) : null), [route.data]);
  const plan = useMemo(
    () => (route.data && itinerary ? todayPlan(route.data, itinerary, localToday(), { date: params.get("date"), refs }) : null),
    [route.data, itinerary, params, refs],
  );
  const go = (date: string | null) => date && router.replace(`/trips/${tripId}/today?date=${date}`);
  // "Starts in" counts to the first night (the trip's start date everywhere else); day 1 here can be the flight out, a day earlier.
  const firstNight = itinerary?.days.find((d) => d.stopId)?.date ?? plan?.date ?? localToday();
  const startsIn = Math.max(0, daysBetween(localToday(), firstNight));
  const setsOffEarly = Boolean(plan && plan.date < firstNight);
  const noNight = plan?.day && itinerary ? dayPlaceName(itinerary, plan.day) : null;

  return (
    <>
      <BoardHeader
        doc={["Today", trip.data?.trip.name]}
        title={plan?.tonight?.stop.city.name ?? plan?.day?.cityName ?? noNight ?? "Today"}
        width="max-w-3xl"
        meta={
          plan ? (
            <>
              <BoardStat label="Day" value={plan.dayIndex ? `${plan.dayIndex}/${plan.totalDays}` : "–"} />
              <BoardStat label="Date" value={dayDate(plan.date)} />
              {plan.tonight ? <BoardStat label="Night" value={`${plan.tonight.night}/${plan.tonight.nights}`} /> : null}
            </>
          ) : null
        }
        actions={
          plan ? (
            <>
              <Button size="sm" variant="board" onClick={() => go(plan.prevDate)} disabled={!plan.prevDate} aria-label="The day before">
                ←
              </Button>
              <Button size="sm" variant="board" onClick={() => router.replace(`/trips/${tripId}/today`)} disabled={!params.get("date")}>
                Today
              </Button>
              <Button size="sm" variant="board" onClick={() => go(plan.nextDate)} disabled={!plan.nextDate} aria-label="The day after">
                →
              </Button>
            </>
          ) : null
        }
      />
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-5 sm:px-6" data-testid="today">
        {trip.isPending || route.isPending ? <Spinner /> : null}
        {trip.error ? <ErrorNote error={trip.error} /> : null}
        {route.error ? <ErrorNote error={route.error} /> : null}
        {plan ? (
          <>
            {plan.totalDays === 0 ? (
              <p className="rounded-xl bg-paper-2 px-4 py-3 text-sm" data-testid="today-phase">
                The current route has no stops yet, so there are no days to show. Add stops on the route and I&apos;ll lay out each day here.
              </p>
            ) : plan.phase === "before" && !params.get("date") ? (
              <p className="rounded-xl bg-paper-2 px-4 py-3 text-sm" data-testid="today-phase">
                {/* Counted to the first night, like My trips; the way out can be the day before. */}
                The trip starts in {startsIn} day{startsIn === 1 ? "" : "s"}.{" "}
                {setsOffEarly ? `You set off the day before, on ${dayDate(plan.date)}. Here's how that day looks.` : "Here's how day 1 looks."}
              </p>
            ) : null}
            {plan.phase === "after" && !params.get("date") ? (
              <p className="rounded-xl bg-paper-2 px-4 py-3 text-sm" data-testid="today-phase">
                The trip ended {plan.daysAway} day{plan.daysAway === 1 ? "" : "s"} ago.{" "}
                <Link href={`/trips/${tripId}/expenses`} className="text-sky hover:underline">
                  Settle up on Expenses
                </Link>
                .
              </p>
            ) : null}

            {plan.checkOut ? (
              <Section title={`Check out in ${plan.checkOut.stop.city.name}`} testId="today-checkout">
                <p className="text-sm">{plan.checkOut.stay ? plan.checkOut.stay.hotel.name : "No hotel recorded."}</p>
              </Section>
            ) : null}

            {plan.legs.length ? (
              <Section title="Travel today" testId="today-legs">
                <ol className="space-y-3">
                  {plan.legs.map(({ leg, cityName, bookingRef, seat }) => (
                    <li key={leg.id} className="flex gap-3" data-testid="today-leg">
                      <ModeIcon mode={leg.mode === "maglev" ? "train" : leg.mode} className="mt-0.5 h-5 w-5 shrink-0 text-rail" />
                      <div className="min-w-0 flex-1 space-y-0.5 text-sm">
                        <div className="font-semibold">
                          {clock(leg.departAt) ? `${clock(leg.departAt)} ` : ""}
                          {leg.from.name} → {clock(leg.arriveAt) ? `${clock(leg.arriveAt)} ` : ""}
                          {leg.to.name}
                        </div>
                        <div className="text-xs text-ink-soft">
                          {[MODE[leg.mode] ?? leg.mode, [leg.operator, leg.number].filter(Boolean).join(" "), legDuration(leg.departAt, leg.arriveAt), `to ${cityName}`]
                            .filter(Boolean)
                            .join(" · ")}
                          {leg.status !== "booked" ? <span className="ml-1 text-warn">· not booked yet</span> : null}
                        </div>
                        {bookingRef || seat ? (
                          <div className="font-mono text-xs">
                            {bookingRef ? (
                              <>
                                Ref <span className="select-all font-semibold">{bookingRef}</span>
                              </>
                            ) : null}
                            {seat ? <span className="ml-3">Seat {seat}</span> : null}
                          </div>
                        ) : null}
                        <MapsLink name={leg.from.name} label="Departure" className="text-xs" />
                      </div>
                    </li>
                  ))}
                </ol>
              </Section>
            ) : null}

            <Section title={plan.tonight ? `Tonight in ${plan.tonight.stop.city.name}` : "Tonight"} testId="today-tonight">
              {plan.tonight ? (
                <div className="space-y-1 text-sm">
                  {plan.tonight.stay ? (
                    <>
                      <div className="font-semibold">
                        {plan.tonight.stay.hotel.name}{" "}
                        <span className="text-xs font-normal text-ink-soft">
                          · {plan.tonight.stay.hotel.areaName}
                          {plan.tonight.stay.status !== "booked" ? " · chosen, not booked yet" : ""}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-3 text-xs">
                        {plan.tonight.checkIn ? <span className="font-medium text-ok">Check in today</span> : null}
                        <MapsLink name={plan.tonight.stay.hotel.name} near={`${plan.tonight.stay.hotel.areaName}, ${plan.tonight.stop.city.name}`} lat={plan.tonight.stay.hotel.lat} lon={plan.tonight.stay.hotel.lon} />
                        {plan.tonight.stay.hotel.url ? (
                          <a href={plan.tonight.stay.hotel.url} target="_blank" rel="noopener noreferrer" className="text-sky hover:underline">
                            Hotel page
                          </a>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <p className="text-ink-soft">
                      No hotel picked for {plan.tonight.stop.city.name} yet.{" "}
                      {current ? (
                        <Link href={`${routeHref(tripId, current.id)}#stop-${plan.tonight.stop.id}`} className="font-medium text-sky hover:underline">
                          Pick one on the route
                        </Link>
                      ) : null}
                    </p>
                  )}
                  <div className="text-xs text-ink-faint">
                    Night {plan.tonight.night} of {plan.tonight.nights}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-ink-soft">
                  {plan.day?.stopId
                    ? `No hotel tonight: a day out in ${plan.day.cityName ?? "town"}, home tonight.`
                    : noNight === "Setting off"
                      ? "No hotel tonight: you're on the way there."
                      : "No hotel tonight: you're on the way home."}
                </p>
              )}
            </Section>

            <Section title="Plans" testId="today-plans">
              {plan.plans.length ? (
                <ol className="space-y-2">
                  {plan.plans.map((p) => (
                    <li key={p.activityId} className="flex items-baseline gap-3 text-sm" data-testid="today-plan">
                      <span className="w-12 shrink-0 font-mono text-xs text-ink-soft">{p.startTime ?? "any time"}</span>
                      <span className="flex-1">
                        {p.title}
                        {p.conflicts.length ? <span className="ml-1 text-xs text-warn">· {p.conflicts[0]!.message}</span> : null}
                      </span>
                      <MapsLink name={p.title} near={plan.day?.cityName ?? undefined} label="" />
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-ink-soft">
                  Nothing planned on this day. Plan ideas onto it from{" "}
                  <Link href={`/trips/${tripId}/itinerary`} className="font-medium text-sky hover:underline">
                    the Itinerary
                  </Link>
                  .
                </p>
              )}
            </Section>

            {/* Near you now: only for the real today, where you are now. */}
            {current && plan.date === localToday() ? (
              <NearYouNow tripId={tripId} routeId={current.id} plan={plan} today={localToday()} canEdit={route.data?.role !== "viewer"} />
            ) : null}

            {plan.tomorrow ? (
              <Section title={`Tomorrow, ${dayDate(plan.tomorrow.date)}`} testId="today-tomorrow">
                <p className="text-sm text-ink-soft">
                  {plan.tomorrow.legs.length
                    ? `Travel day: ${plan.tomorrow.legs.map((l) => `${l.from.name} → ${l.to.name}`).join(", ")}.`
                    : plan.tomorrow.cityName
                      ? `In ${plan.tomorrow.cityName}.`
                      : `${itinerary ? dayPlaceName(itinerary, plan.tomorrow) : "Heading home"}.`}{" "}
                  {plan.tomorrow.items.length ? `${plan.tomorrow.items.length} thing${plan.tomorrow.items.length === 1 ? "" : "s"} planned.` : ""}
                </p>
              </Section>
            ) : null}

            <div className="flex flex-wrap gap-2 text-sm">
              <ButtonLink href={cameraHref(tripId)} size="sm" data-testid="today-camera">
                Camera
              </ButtonLink>
              <ButtonLink href={`/trips/${tripId}/expenses`} size="sm">
                Record an expense
              </ButtonLink>
              <ButtonLink href={`/trips/${tripId}/itinerary`} size="sm" variant="ghost">
                Whole itinerary
              </ButtonLink>
              <ButtonLink href={`/trips/${tripId}/print`} size="sm" variant="ghost">
                Trip on paper
              </ButtonLink>
              {current ? (
                <ButtonLink href={routeHref(tripId, current.id)} size="sm" variant="ghost">
                  The route
                </ButtonLink>
              ) : null}
            </div>
          </>
        ) : null}
      </main>
    </>
  );
}

export default function TodayPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <Today tripId={tripId} />
      </Suspense>
    </RequireAuth>
  );
}
