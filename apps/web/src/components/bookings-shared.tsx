"use client";

import type { BookingsResult } from "@gadaboo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { ButtonLink } from "./ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { routeHref } from "@/lib/routes";
import { keys } from "@/lib/query-keys";

/**
 * What is booked and what is left to book, for one Route or (null) the Current route: one answer from the API, cached
 * once for the Booked and To book pages, Today and the printout (and kept in the offline copy).
 */
export function useBookings(tripId: string, routeId: string | null) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: keys.bookings(tripId, routeId),
    queryFn: () => api<BookingsResult>(`/trips/${tripId}/bookings${routeId ? `?routeId=${encodeURIComponent(routeId)}` : ""}`),
    enabled: ready,
  });
}

export const money = (n: number | null | undefined) => (n == null ? "price not set" : `$${Math.round(n).toLocaleString()}`);

/**
 * How many things are left to book: each ticket and each hotel counts once, plus the way home. The same count as
 * "Next to book" on the route, so the two pages never disagree (a stop missing both its train and its hotel is two).
 */
export function thingsToBook(b: Pick<BookingsResult, "toBook" | "homeToBook">): { things: number; stops: number } {
  const things = b.toBook.reduce((n, t) => n + (t.needsTransport ? 1 : 0) + (t.needsStay ? 1 : 0), 0) + (b.homeToBook ? 1 : 0);
  return { things, stops: b.toBook.length };
}

export function SectionHeading({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-sm font-semibold">{children}</h2>
      {note ? <span className="text-xs text-ink-soft">{note}</span> : null}
    </div>
  );
}

/** Which route the page is about, and a way into it. `page` is the page's own path under the trip. */
export function BookingsRoutePicker({ tripId, page, b }: { tripId: string; page: "bookings" | "to-book"; b: BookingsResult }) {
  const router = useRouter();
  return (
    <>
      <label htmlFor="bookings-route" className="sr-only">
        Route
      </label>
      <select
        id="bookings-route"
        value={b.route.id}
        onChange={(e) => router.replace(`/trips/${tripId}/${page}?route=${encodeURIComponent(e.target.value)}`)}
        className="h-8 max-w-[14rem] rounded-lg border border-board-3 bg-board-2 px-2 text-xs font-medium text-amber-soft focus:outline-none"
      >
        {b.routes.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
            {r.isCurrent ? " (current)" : ""}
          </option>
        ))}
      </select>
      <ButtonLink href={routeHref(tripId, b.route.id)} size="sm" variant="board">
        Open the route
      </ButtonLink>
    </>
  );
}
