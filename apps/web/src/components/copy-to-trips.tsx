"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { useCopyShare } from "@/lib/share";
import { defaultStart } from "@/lib/share-format";
import { RequireAuth } from "./shell";
import { useToast } from "./toast";
import { Button, ErrorNote, Input } from "./ui";

/**
 * "Copy to my trips" on a shared trip's page (feature 13): pick a start date and the route becomes a new trip of your
 * own, with the stops, nights and planned activities moved to fit. Bookings, votes and the group don't come along.
 *
 * Signed out, it asks you to sign in first.
 * TODO(feature 2, guests): once POST /auth/guest is merged, start a guest here instead of the sign-in card, so someone
 * without an account can copy straight away. The copy call already works for any signed-in token, guests included.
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
        <RequireAuth compact>
          <CopyForm slug={slug} title={title} />
        </RequireAuth>
      ) : (
        <Button variant="primary" onClick={() => setOpen(true)} data-testid="copy-open">
          Copy to my trips
        </Button>
      )}
    </section>
  );
}

function CopyForm({ slug, title }: { slug: string; title: string }) {
  const { me } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const copy = useCopyShare(slug);
  // Set after the first render: the server doesn't know the visitor's today.
  const [start, setStart] = useState("");
  useEffect(() => setStart((was) => was || defaultStart()), []);

  if (me?.isDemo) {
    return <p className="text-sm text-ink-soft">The demo is read-only. Sign out from the menu and sign in to copy this trip.</p>;
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!start) return;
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
        <Button type="submit" variant="primary" disabled={copy.isPending || !start} data-testid="copy-submit">
          {copy.isPending ? "Copying…" : "Copy to my trips"}
        </Button>
      </div>
      {copy.error ? <ErrorNote error={copy.error} /> : null}
    </form>
  );
}
