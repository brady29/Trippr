"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { useCopyShare } from "@/lib/share";
import { defaultStart } from "@/lib/share-format";
import { useStartGuest } from "./guest";
import { RequireAuth } from "./shell";
import { useToast } from "./toast";
import { Button, ErrorNote, Input, Spinner } from "./ui";

/**
 * "Copy to my trips" on a shared trip's page (feature 13): pick a start date and the route becomes a new trip of your
 * own, with the stops, nights and planned activities moved to fit. Bookings, votes and the group don't come along.
 *
 * Signed out, it starts a guest (feature 2) when you press Copy, so someone without an account can copy straight away
 * and sign up later to keep it. Where guests are turned off, it asks you to sign in first.
 */
export function CopyToTrips({ slug, title }: { slug: string; title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section id="copy" className="ticket space-y-3 p-4 sm:p-5" aria-label="Copy to my trips" data-testid="copy-to-trips">
      <div>
        <h2 className="text-base font-semibold">Make this trip yours</h2>
        <p className="mt-0.5 text-sm text-ink-soft">Copy it into your trips on your own dates, then change anything. Bookings and the group stay here.</p>
      </div>
      {open ? (
        <SignedInOrGuest>
          <CopyForm slug={slug} title={title} />
        </SignedInOrGuest>
      ) : (
        <Button variant="primary" onClick={() => setOpen(true)} data-testid="copy-open">
          Copy to my trips
        </Button>
      )}
    </section>
  );
}

/** The form for anyone signed in, or signed out where guests can start; otherwise the sign-in card. */
function SignedInOrGuest({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const guest = useStartGuest();
  if (status === "loading") return <Spinner />;
  if (status === "signedIn" || guest.ready) return <>{children}</>;
  return <RequireAuth compact>{children}</RequireAuth>;
}

function CopyForm({ slug, title }: { slug: string; title: string }) {
  const { me, status } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const copy = useCopyShare(slug);
  const guest = useStartGuest();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // Set after the first render: the server doesn't know the visitor's today.
  const [start, setStart] = useState("");
  useEffect(() => setStart((was) => was || defaultStart()), []);

  if (me?.isDemo) {
    return <p className="text-sm text-ink-soft">The demo is read-only. Sign out from the menu and sign in to copy this trip.</p>;
  }
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!start || starting) return;
        // Signed out: a guest account on this device first (checked by Turnstile where it's set up), then the copy.
        if (status !== "signedIn") {
          setStarting(true);
          setStartError(null);
          try {
            await guest.start();
          } catch (err) {
            setStartError(err instanceof Error ? err.message : "That didn't work. Try again.");
            return;
          } finally {
            setStarting(false);
          }
        }
        copy.mutate(
          { startDate: start, name: title },
          {
            onSuccess: ({ tripId }) => {
              toast("Copied. It's yours to change.", "ok");
              router.push(`/trips/${tripId}`);
            },
          },
        );
      }}
    >
      <label htmlFor="copy-start" className="block text-xs font-medium uppercase tracking-wide text-ink-soft">
        When do you leave?
      </label>
      <div className="flex flex-wrap gap-2">
        <Input id="copy-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} required className="w-auto" data-testid="copy-start" />
        <Button type="submit" variant="primary" disabled={starting || copy.isPending || !start} data-testid="copy-submit">
          {starting || copy.isPending ? "Copying…" : "Copy to my trips"}
        </Button>
      </div>
      {status !== "signedIn" ? <p className="text-xs text-ink-soft">No account needed. Sign up later to keep it.</p> : null}
      {startError ? (
        <p role="alert" className="text-sm text-err">
          {startError}
        </p>
      ) : null}
      {copy.error ? <ErrorNote error={copy.error} /> : null}
    </form>
  );
}
