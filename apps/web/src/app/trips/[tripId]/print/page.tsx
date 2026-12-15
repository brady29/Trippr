"use client";

import type { BookingsResult } from "@gadaboo/contracts";
import { buildItinerary, dayDate, dayPlaceName, shortDate } from "@gadaboo/rules";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo } from "react";
import { RequireAuth } from "@/components/shell";
import { Button, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useRoute, useTrip } from "@/lib/queries";
import { clock } from "@/lib/today";
import { usePageTitle } from "@/lib/title";

const MODE: Record<string, string> = { flight: "Flight", hsr: "High-speed train", train: "Train", road: "Road", boat: "Boat", maglev: "Maglev" };

/**
 * The trip on paper: every day of the current route with its tickets (times,
 * numbers, references and seats for editors), hotels and plans, in plain black
 * on white. Print it, or save it as a PDF, as a backup for when phones die.
 */
function Pack({ tripId }: { tripId: string }) {
  const ready = useAuth().status === "signedIn";
  const trip = useTrip(tripId);
  const current = trip.data?.routes.find((r) => r.isCurrent) ?? trip.data?.routes[0];
  const route = useRoute(current?.id ?? "");
  const bookings = useQuery({ queryKey: ["bookings", tripId, "current"], queryFn: () => api<BookingsResult>(`/trips/${tripId}/bookings`), enabled: ready });
  const refs = useMemo(() => new Map((bookings.data?.booked ?? []).flatMap((b) => (b.kind === "leg" ? [[b.id, b] as const] : []))), [bookings.data]);
  const itinerary = useMemo(() => (route.data ? buildItinerary(route.data.stops) : null), [route.data]);
  const stopById = useMemo(() => new Map((route.data?.stops ?? []).map((s) => [s.id, s])), [route.data]);
  // Also the name a browser suggests when saving the page as a PDF.
  usePageTitle(trip.data ? `${trip.data.trip.name} on paper` : "Trip on paper");

  if (trip.isPending || (current && route.isPending)) return <div className="mx-auto max-w-3xl px-4 py-8"><Spinner /></div>;
  if (trip.error) return <div className="mx-auto max-w-3xl px-4 py-8"><ErrorNote error={trip.error} /></div>;
  if (route.error) return <div className="mx-auto max-w-3xl px-4 py-8"><ErrorNote error={route.error} /></div>;
  if (!route.data || !itinerary) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8 text-sm text-ink-soft">
        This trip has no route to print yet.{" "}
        <Link href={`/trips/${tripId}`} className="font-medium text-sky hover:underline">
          Back to the trip
        </Link>
      </div>
    );
  }
  const view = route.data;
  const days = itinerary.days;

  return (
    <div className="px-3 py-5 sm:px-6 print:p-0">
      <p className="mx-auto mb-3 flex max-w-3xl flex-wrap items-center justify-between gap-2 text-sm text-ink-soft print:hidden">
        <Link href={`/trips/${tripId}/itinerary`} className="font-medium text-sky hover:underline">
          ← Back to the itinerary
        </Link>
        <span>This is how the page prints: black on white, whatever the app&apos;s colours.</span>
      </p>
      {/* A white sheet on screen too, so the preview reads the same in night mode as on paper. */}
      <main
        className="mx-auto max-w-3xl rounded-lg bg-white px-5 py-6 text-[13px] leading-snug text-black shadow-xl ring-1 ring-black/10 sm:px-8 print:max-w-none print:rounded-none print:px-0 print:py-0 print:shadow-none print:ring-0"
        data-testid="trip-pack"
      >
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">{view.trip.name}</h1>
          <p className="text-sm">
            {view.route.name} · {days[0] ? dayDate(days[0].date) : ""} to {days.at(-1) ? dayDate(days.at(-1)!.date) : ""} · {days.length} days ·{" "}
            {view.trip.travellers} traveller{view.trip.travellers === 1 ? "" : "s"}
          </p>
          <p className="text-xs text-neutral-600">Printed {new Date().toLocaleDateString("en-CA", { dateStyle: "medium" })}. Check the app for changes made after this.</p>
        </div>
        <Button className="print:hidden" variant="primary" onClick={() => window.print()} data-testid="print-button">
          Print or save as PDF
        </Button>
      </div>

      <ol className="space-y-3">
        {days.map((d) => {
          const stop = d.stopId ? stopById.get(d.stopId) : undefined;
          const stay = stop ? (stop.stays.find((s) => s.status === "booked") ?? stop.stays.find((s) => s.status === "chosen")) : undefined;
          return (
            <li key={d.date} className="print-avoid-break border-t border-neutral-300 pt-2" data-testid="pack-day">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="font-semibold">
                  Day {d.index} · {dayDate(d.date)} · {dayPlaceName(itinerary, d)}
                </h2>
                {stop ? (
                  <span className="text-xs text-neutral-600">
                    Night {Math.round((Date.parse(d.date) - Date.parse(stop.arrive)) / 86_400_000) + 1} of {stop.nights}
                  </span>
                ) : null}
              </div>
              {d.legs.length ? (
                <ul className="mt-1 space-y-0.5">
                  {d.legs.map((l) => {
                    const b = refs.get(l.id);
                    return (
                      <li key={l.id}>
                        <span className="font-medium">
                          {MODE[l.mode] ?? l.mode} {[l.operator, l.number].filter(Boolean).join(" ")}
                        </span>{" "}
                        {clock(l.departAt) ?? ""} {l.from.name} → {clock(l.arriveAt) ?? ""} {l.to.name}
                        {b?.bookingRef ? <span className="font-mono"> · Ref {b.bookingRef}</span> : null}
                        {b?.seat ? <span className="font-mono"> · Seat {b.seat}</span> : null}
                        {l.status && l.status !== "booked" ? <span className="text-neutral-600"> · not booked</span> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {stay ? (
                <p className="mt-1">
                  <span className="font-medium">Sleep:</span> {stay.hotel.name}, {stay.hotel.areaName}
                  {stop && stop.arrive === d.date ? " (check in)" : ""}
                  {stay.status !== "booked" ? <span className="text-neutral-600"> · not booked</span> : null}
                </p>
              ) : stop ? (
                <p className="mt-1 text-neutral-600">Sleep: no hotel picked yet</p>
              ) : null}
              {d.items.length ? (
                <p className="mt-1">
                  <span className="font-medium">Plans:</span>{" "}
                  {[...d.items]
                    .sort((a, b) => (a.startTime ?? "99").localeCompare(b.startTime ?? "99"))
                    .map((i) => `${i.startTime ? `${i.startTime} ` : ""}${i.title}`)
                    .join(" · ")}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>

      {bookings.data && !bookings.data.canSeePrivate ? (
        <p className="mt-4 text-xs text-neutral-600">Booking references and seats are printed for editors and the owner only.</p>
      ) : null}
      <p className="mt-4 text-xs text-neutral-600">
        Home on {shortDate(view.checks.returnDate)}. Made with Gadaboo from the route “{view.route.name}”.
      </p>
      </main>
    </div>
  );
}

export default function PrintPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Pack tripId={tripId} />
    </RequireAuth>
  );
}
