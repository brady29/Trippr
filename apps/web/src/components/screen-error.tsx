"use client";

import type { TripDetail, TripListItem } from "@gadaboo/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { forgetTrip, keys } from "@/lib/queries";
import { usePageTitle } from "@/lib/title";
import { useToast } from "./toast";
import { Button, ButtonLink } from "./ui";

const statusOf = (error: unknown) => (error instanceof Error && "status" in error ? Number((error as { status: unknown }).status) : null);

/**
 * A whole screen that couldn't be shown: the trip or route isn't there (or isn't one you're on), or the request
 * failed. It used to be one red line at the top of an empty page, under a tab still titled "Gadaboo", with only
 * "Back to my trips" to go on. This says which it is, and offers the nearest way back first.
 */
export function ScreenError({
  error,
  what,
  back,
  onRetry,
  tripId,
}: {
  error: unknown;
  what: "trip" | "route";
  /** The missing trip, when `what` is "trip": if it is on your list, it was deleted or you were taken off it. */
  tripId?: string;
  /** The nearest place that does exist: a missing route's trip. */
  back?: { href: string; label: string };
  onRetry?: () => void;
}) {
  const status = statusOf(error);
  const missing = status === 404 || status === 403;
  usePageTitle(missing ? `${what === "trip" ? "Trip" : "Route"} not found` : "Something went wrong");
  useGoneTrip(missing && what === "trip" ? tripId : undefined);
  return (
    <main className="mx-auto max-w-md px-4 py-16 text-center" data-testid="screen-error">
      <h1 className="text-xl font-semibold">{missing ? `That ${what} isn't here` : `The ${what} didn't load`}</h1>
      <p className="mt-2 text-sm text-ink-soft" role="alert">
        {missing
          ? what === "trip"
            ? "It may have been removed, or the link is to a trip you haven't been invited to. If a friend sent it, ask them for an invite link."
            : "It may have been deleted since the link was made. The trip's other routes are still there."
          : `${error instanceof Error ? error.message : "Something went wrong"}. Check your connection and try again.`}
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {!missing && onRetry ? (
          <Button variant="primary" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
        {back ? (
          <ButtonLink href={back.href} variant={missing ? "primary" : "secondary"}>
            {back.label}
          </ButtonLink>
        ) : null}
        <ButtonLink href="/" variant={missing && !back ? "primary" : "secondary"}>
          My trips
        </ButtonLink>
      </div>
    </main>
  );
}

/**
 * A trip on your list that isn't there any more was deleted, or you were taken off it (perhaps while this tab was
 * idle). Rather than a "not found" for a trip you know, back to My trips with a word on why; its cached answers are
 * forgotten once this screen has gone, so nothing asks for it again.
 */
function useGoneTrip(tripId: string | undefined) {
  const qc = useQueryClient();
  // In a ref, so a new router or toast function never runs this twice.
  const leave = useRef({ router: useRouter(), toast: useToast() });
  useEffect(() => {
    if (!tripId) return;
    if (!qc.getQueryData<TripListItem[]>(keys.trips)?.some((t) => t.id === tripId)) return;
    const name = qc.getQueryData<TripDetail>(keys.trip(tripId))?.trip.name ?? qc.getQueryData<TripListItem[]>(keys.trips)?.find((t) => t.id === tripId)?.name;
    qc.setQueryData<TripListItem[]>(keys.trips, (list) => list?.filter((t) => t.id !== tripId));
    leave.current.router.replace("/");
    leave.current.toast(`${name ?? "That trip"} isn't one of your trips any more: it was deleted, or you were taken off it.`, "ok");
    return () => forgetTrip(qc, tripId);
  }, [tripId, qc]);
}
