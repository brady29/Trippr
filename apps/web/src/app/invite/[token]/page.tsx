"use client";

import { hasRole, type InvitePreview, type Role } from "@gadaboo/contracts";
import { shortDate } from "@gadaboo/rules";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { Button, ButtonLink, ErrorNote, Spinner } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { keys, useTrips } from "@/lib/queries";

/** What each role can do, as the person joining would say it. */
const CAN: Record<Role, string> = {
  viewer: "you can look around, vote and comment",
  editor: "you can change the plan, vote and comment",
  owner: "you can change everything, and invite or remove people",
};
const a = (role: Role) => (role === "viewer" ? "a" : "an");

function Accept({ token, preview }: { token: string; preview: InvitePreview }) {
  const router = useRouter();
  const qc = useQueryClient();
  // Whether this person is on the trip already (people open their own invite link to see that it works).
  const mine = useTrips().data?.find((t) => t.id === preview.trip.id);
  const accept = useMutation({
    mutationFn: () => api<{ tripId: string }>(`/invites/${token}/accept`, { method: "POST" }),
    // Someone new gets a welcome on the trip's home page; someone who was on it already just goes there.
    onSuccess: ({ tripId }) => {
      // The list of trips now has one more in it.
      void qc.invalidateQueries({ queryKey: keys.trips });
      router.replace(`/trips/${tripId}${mine ? "" : "?welcome=1"}`);
    },
  });
  if (mine && hasRole(mine.role, preview.role)) {
    return (
      <div className="space-y-3" data-testid="invite-already">
        <p className="text-sm text-ink-soft">
          You&apos;re already on this trip as {a(mine.role)} <strong className="text-ink">{mine.role}</strong>, so there&apos;s nothing to join. Send this link
          to the people you want to bring along.
        </p>
        <ButtonLink href={`/trips/${preview.trip.id}`} variant="primary">
          Open the trip
        </ButtonLink>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <Button variant="primary" onClick={() => accept.mutate()} disabled={accept.isPending || preview.expired}>
        {mine ? `Become ${a(preview.role)} ${preview.role}` : `Join as ${preview.role}`}
      </Button>
      {accept.error ? <ErrorNote error={accept.error} /> : null}
    </div>
  );
}

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const preview = useQuery({ queryKey: ["invite", token], queryFn: () => api<InvitePreview>(`/invites/${token}`) });
  return (
    <>
      <BoardHeader eyebrow="You're invited" title={preview.data?.trip.name ?? "Invite"} doc={["Invite", preview.data?.trip.name]} width="max-w-xl" />
      <main className="mx-auto max-w-xl space-y-4 px-4 py-6 sm:px-6">
        {preview.isPending ? <Spinner /> : null}
        {preview.error instanceof ApiError && preview.error.status === 404 ? (
          <section className="rounded-2xl border border-line bg-card p-4 sm:p-5" data-testid="invite-gone">
            <p className="font-semibold">This invite link doesn&apos;t work any more</p>
            <p className="mt-1 text-sm text-ink-soft">It may have been used already or replaced. Ask whoever sent it for a new link. If you&apos;ve joined before, the trip is in My trips.</p>
            <Link href="/" className="mt-3 inline-flex h-10 items-center rounded-lg border border-line px-3.5 text-sm font-medium hover:border-ink-faint">
              Go to my trips
            </Link>
          </section>
        ) : preview.error ? (
          <ErrorNote error={preview.error} />
        ) : null}
        {preview.data ? (
          <section className="ticket grid grid-cols-[minmax(0,1fr)_auto]" aria-label="Your invite">
            <div className="space-y-3 p-4 sm:p-5">
              <div>
                <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-ink-faint">Trip</div>
                <div className="text-lg font-semibold">{preview.data.trip.name}</div>
              </div>
              <p className="text-sm text-ink-soft">
                You&apos;ll join as {a(preview.data.role)} <strong className="text-ink">{preview.data.role}</strong>: {CAN[preview.data.role]}.
                {preview.data.expired ? " This link has expired; ask for a new one." : ""}
              </p>
              {/* For a friend who has never seen the app: what they are being invited to. */}
              <p className="text-xs text-ink-faint">
                I&apos;m Gadaboo. I help the group plan this trip together: the route, ideas to vote on, bookings and what it all costs.
              </p>
            </div>
            <div className="flex flex-col items-center justify-center border-l-2 border-dashed border-line px-4 text-center">
              <div className="text-[10px] uppercase tracking-[0.16em] text-ink-faint">Departs</div>
              <div className="font-mono text-lg font-semibold">{shortDate(preview.data.trip.startDate)}</div>
            </div>
          </section>
        ) : null}
        {preview.data ? (
          <RequireAuth
            compact
            lead={
              <>
                New to Gadaboo? Create a free account, or sign in, and you&apos;ll come straight back here to join <b className="text-ink">{preview.data.trip.name}</b>.
              </>
            }
          >
            <Accept token={token} preview={preview.data} />
          </RequireAuth>
        ) : null}
      </main>
    </>
  );
}
