"use client";

import { usePageTitle } from "@/lib/title";
import { Button, ButtonLink } from "./ui";

const statusOf = (error: unknown) => (error instanceof Error && "status" in error ? Number((error as { status: unknown }).status) : null);

/**
 * A whole screen that couldn't be shown: the trip or route isn't there (or isn't one you're on), or the request
 * failed. It used to be one red line at the top of an empty page, under a tab still titled "Trippr", with only
 * "Back to my trips" to go on. This says which it is, and offers the nearest way back first.
 */
export function ScreenError({
  error,
  what,
  back,
  onRetry,
}: {
  error: unknown;
  what: "trip" | "route";
  /** The nearest place that does exist: a missing route's trip. */
  back?: { href: string; label: string };
  onRetry?: () => void;
}) {
  const status = statusOf(error);
  const missing = status === 404 || status === 403;
  usePageTitle(missing ? `${what === "trip" ? "Trip" : "Route"} not found` : "Something went wrong");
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
