"use client";

import type { BookingItem, LegBooking, StayBooking } from "@gadaboo/contracts";
import { dayDate } from "@gadaboo/rules";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { BookingsRoutePicker, SectionHeading, money, thingsToBook, useBookings } from "@/components/bookings-shared";
import { ModeIcon } from "@/components/icons";
import { MapsLink } from "@/components/maps-link";
import { RemindersCard } from "@/components/reminders-card";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { ErrorNote, Spinner } from "@/components/ui";
import { formatLegTime } from "@/lib/explorer";
import { bookingExpenseHref, bookingSource, useLedger } from "@/lib/expenses";

const MODE_LABEL: Record<string, string> = { flight: "Flight", hsr: "High-speed train", train: "Train", road: "Road", boat: "Boat", maglev: "Maglev" };
const STATUS_STYLE: Record<string, string> = {
  booked: "bg-ok/15 text-ok",
  held: "bg-warn/15 text-warn",
  chosen: "bg-sky/15 text-sky",
};
function LegCard({ item, travellers, extra }: { item: LegBooking; travellers: number; extra?: ReactNode }) {
  return (
    <li className="ticket flex flex-col sm:flex-row" data-testid="booking-item" data-kind="leg">
      <div className="flex items-center gap-3 p-3 sm:w-44 sm:flex-col sm:items-start sm:justify-center sm:p-4">
        <ModeIcon mode={item.mode === "maglev" ? "train" : item.mode} className={item.mode === "flight" ? "h-6 w-6 text-sky" : "h-6 w-6 text-rail"} />
        <div>
          <div className="font-mono text-xs text-ink-faint">{dayDate(item.date)}</div>
          <div className="text-sm font-semibold">{MODE_LABEL[item.mode] ?? item.mode}</div>
        </div>
      </div>
      <div className="ticket-perf flex min-w-0 flex-1 flex-col gap-1.5 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-semibold">{item.from.name}</span>
          <MapsLink name={item.from.name} label="" />
          <span className="text-ink-faint">→</span>
          <span className="font-semibold">{item.to.name}</span>
          <MapsLink name={item.to.name} label="" />
          <span className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STATUS_STYLE[item.status] ?? ""}`}>{item.status}</span>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
          {item.operator || item.number ? <span>{[item.operator, item.number].filter(Boolean).join(" ")}</span> : null}
          {item.departAt ? <span>Departs {formatLegTime(item.departAt)}</span> : null}
          {item.arriveAt ? <span>Arrives {formatLegTime(item.arriveAt)}</span> : null}
          <span>{item.stopId === "home" ? `Getting home${item.cityName !== "home" ? ` to ${item.cityName}` : ""}` : `Into ${item.cityName} (stop ${item.stopOrder + 1})`}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="font-mono">
            {money(item.pricePerPersonCad)} pp{item.groupCad != null ? ` · ${money(item.groupCad)} for ${travellers}` : ""}
          </span>
          {item.bookingRef ? (
            <span>
              Ref <span className="font-mono font-semibold select-all">{item.bookingRef}</span>
            </span>
          ) : null}
          {item.seat ? (
            <span>
              Seat <span className="font-mono font-semibold">{item.seat}</span>
            </span>
          ) : null}
        </div>
        {extra}
      </div>
    </li>
  );
}

function StayCard({ item, travellers, extra }: { item: StayBooking; travellers: number; extra?: ReactNode }) {
  return (
    <li className="ticket flex flex-col sm:flex-row" data-testid="booking-item" data-kind="stay">
      <div className="flex items-center gap-3 p-3 sm:w-44 sm:flex-col sm:items-start sm:justify-center sm:p-4">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="text-sky">
          <path d="M3 18V7M3 13h18v5M21 13a3 3 0 0 0-3-3h-7v3M7 11.5a1.5 1.5 0 1 0 0-.01" />
        </svg>
        <div>
          <div className="font-mono text-xs text-ink-faint">{dayDate(item.checkIn)}</div>
          <div className="text-sm font-semibold">Hotel · {item.nights} night{item.nights === 1 ? "" : "s"}</div>
        </div>
      </div>
      <div className="ticket-perf flex min-w-0 flex-1 flex-col gap-1.5 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {item.url ? (
            <a href={item.url} target="_blank" rel="noreferrer" className="font-semibold hover:underline">
              {item.hotelName}
            </a>
          ) : (
            <span className="font-semibold">{item.hotelName}</span>
          )}
          <MapsLink name={item.hotelName} near={`${item.areaName}, ${item.cityName}`} label="" />
          <span className="text-ink-soft">
            {item.areaName}, {item.cityName}
          </span>
          <span className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STATUS_STYLE[item.status] ?? ""}`}>{item.status}</span>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
          <span>
            Check in {dayDate(item.checkIn)} · check out {dayDate(item.checkOut)}
          </span>
          {item.rooms ? <span>{item.rooms} room{item.rooms === 1 ? "" : "s"}</span> : null}
        </div>
        <div className="font-mono text-xs">
          {item.perPersonPerNightCad != null ? `${money(item.perPersonPerNightCad)} pp a night · ` : ""}
          {money(item.pricePerPersonCad)} pp{item.groupCad != null ? ` · ${money(item.groupCad)} for ${travellers}` : ""}
        </div>
        {extra}
      </div>
    </li>
  );
}

/** "Record as expense" for a booked item, or a note that it's already in the expenses. */
function ExpenseLink({ tripId, item, recorded }: { tripId: string; item: BookingItem; recorded: boolean }) {
  return recorded ? (
    <span className="text-xs text-ok" data-testid="booking-expensed">
      In the expenses
    </span>
  ) : (
    <Link href={bookingExpenseHref(tripId, item)} className="text-xs font-medium text-sky hover:underline" data-testid="booking-to-expense">
      Record as expense
    </Link>
  );
}

function ItemList({ items, travellers, expense }: { items: BookingItem[]; travellers: number; expense?: { tripId: string; sources: Set<string> } }) {
  return (
    <ol className="space-y-3">
      {items.map((i) => {
        const extra = expense ? <ExpenseLink tripId={expense.tripId} item={i} recorded={expense.sources.has(bookingSource(i))} /> : undefined;
        return i.kind === "leg" ? <LegCard key={i.id} item={i} travellers={travellers} extra={extra} /> : <StayCard key={i.id} item={i} travellers={travellers} extra={extra} />;
      })}
    </ol>
  );
}

function Bookings({ tripId }: { tripId: string }) {
  const routeId = useSearchParams().get("route");
  const q = useBookings(tripId, routeId);
  const b = q.data;
  const ledger = useLedger(tripId);
  const expense = ledger.data?.canEdit ? { tripId, sources: new Set(ledger.data.expenses.map((e) => e.source).filter((x): x is string => Boolean(x))) } : undefined;
  const left = b ? thingsToBook(b).things : 0;

  return (
    <>
      <BoardHeader
        eyebrow={`${b?.trip.name ?? "Trip"} · bookings`}
        title="Booked"
        doc={["Booked", b?.trip.name]}
        width="max-w-5xl"
        meta={
          b ? (
            <>
              <BoardStat label="Booked" value={`${b.totals.bookedCount} item${b.totals.bookedCount === 1 ? "" : "s"}`} />
              <BoardStat label="Per person" value={money(b.totals.bookedPerPersonCad)} />
              <BoardStat label={(b.trip.travellers ?? 1) > 1 ? `For all ${b.trip.travellers}` : "In all"} value={money(b.totals.bookedGroupCad)} />
            </>
          ) : null
        }
        actions={b ? <BookingsRoutePicker tripId={tripId} page="bookings" b={b} /> : null}
      />
      <main className="mx-auto max-w-5xl space-y-7 px-4 py-5 sm:px-6">
        {q.isPending ? <Spinner /> : null}
        {q.error ? <ErrorNote error={q.error} /> : null}
        {b ? (
          <>
            <p className="text-sm text-ink-soft" data-testid="to-book-link">
              {left ? `You still have ${left} thing${left === 1 ? "" : "s"} to book on ${b.route.name}: ` : `Nothing left to book on ${b.route.name}. `}
              <Link href={`/trips/${tripId}/to-book${routeId ? `?route=${encodeURIComponent(routeId)}` : ""}`} className="font-medium text-sky hover:underline">
                {left ? "see To book" : "See To book"}
              </Link>
              .
            </p>
            <section aria-labelledby="booked-heading">
              <SectionHeading note={b.booked.length ? `${money(b.totals.bookedGroupCad)} for ${b.trip.travellers}` : undefined}>
                <span id="booked-heading">Booked · {b.booked.length}</span>
              </SectionHeading>
              {b.booked.length ? (
                <ItemList items={b.booked} travellers={b.trip.travellers} expense={expense} />
              ) : (
                <p className="rounded-2xl border border-dashed border-line px-4 py-6 text-center text-sm text-ink-soft">
                  Nothing booked on {b.route.name} yet. Once you book a ticket or hotel, mark it as booked in the route editor and I&apos;ll list it here.
                </p>
              )}
            </section>

            {b.pending.length ? (
              <section aria-labelledby="pending-heading">
                <SectionHeading note={`${money(b.totals.pendingPerPersonCad)} pp`}>
                  <span id="pending-heading">Picked, not booked yet · {b.pending.length}</span>
                </SectionHeading>
                <ItemList items={b.pending} travellers={b.trip.travellers} />
              </section>
            ) : null}
            <RemindersCard tripId={tripId} />
            {!b.canSeePrivate ? <p className="text-xs text-ink-faint">Only editors and the owner can see booking references and seats.</p> : null}
          </>
        ) : null}
      </main>
    </>
  );
}

export default function BookingsPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <Bookings tripId={tripId} />
      </Suspense>
    </RequireAuth>
  );
}
