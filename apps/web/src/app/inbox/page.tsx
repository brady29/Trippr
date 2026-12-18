"use client";

import type { HeldMessage, InboxItem, UserInboxResult } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { useToast } from "@/components/toast";
import { UsernameForm } from "@/components/username";
import { Button, ErrorNote, Select, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { keys, refreshAfter } from "@/lib/query-keys";

const when = (iso: string) => new Date(iso).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function useMyInbox() {
  const ready = useAuth().status === "signedIn";
  return useQuery({ queryKey: keys.myInbox, queryFn: () => api<UserInboxResult>("/me/inbox"), enabled: ready });
}

/** One email waiting for its trip: what was found in it, and a picker to send it to a trip. */
function HeldCard({ message, trips }: { message: HeldMessage; trips: UserInboxResult["trips"] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [tripId, setTripId] = useState(trips.length === 1 ? trips[0]!.id : "");
  const done = () => void qc.invalidateQueries({ queryKey: keys.myInbox });
  const assign = useMutation({
    mutationFn: () => api<InboxItem[]>(`/me/inbox/${message.id}/assign`, { method: "POST", body: { tripId } }),
    onSuccess: (items) => {
      done();
      const added = items.filter((i) => i.status === "applied").length;
      // Anything applied is already on the trip: its routes, ideas and stays are stale, not just its inbox.
      refreshAfter(qc, { kind: added ? "inboxApplied" : "inbox", tripId });
      const name = trips.find((t) => t.id === tripId)?.name ?? "the trip";
      toast(added ? `Added ${added} to ${name}` : `Sent to ${name}'s inbox`, "ok");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't work", "error"),
  });
  const dismiss = useMutation({ mutationFn: () => api(`/me/inbox/${message.id}/dismiss`, { method: "POST" }), onSuccess: done });
  const waiting = message.status === "waiting";

  return (
    <li className="ticket flex flex-col gap-2 p-3 sm:p-4" data-testid="held-message" data-status={message.status}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 font-semibold">{message.subject ?? "(no subject)"}</span>
        <span className="text-[11px] text-ink-faint">{when(message.receivedAt)}</span>
      </div>
      {message.summaries.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-sm">
          {message.summaries.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      ) : null}
      {message.note ? <p className="text-xs text-ink-soft">{message.note}</p> : null}
      <p className="text-[11px] text-ink-faint">From {message.fromName ?? message.from ?? "someone"}</p>
      {waiting ? (
        <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Select aria-label="Trip to add it to" value={tripId} onChange={(e) => setTripId(e.target.value)} className="h-8 text-xs">
            <option value="">Pick a trip</option>
            {trips.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.startDate})
              </option>
            ))}
          </Select>
          <Button size="sm" variant="primary" disabled={!tripId || assign.isPending} onClick={() => assign.mutate()}>
            {assign.isPending ? "Adding…" : "Add to trip"}
          </Button>
          <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
            Discard
          </Button>
        </div>
      ) : message.status === "assigned" && message.tripId ? (
        <Link href={`/trips/${message.tripId}/inbox`} className="text-xs font-medium text-sky hover:underline">
          {message.note ?? "Added"} See it in the trip&apos;s inbox
        </Link>
      ) : null}
    </li>
  );
}

function MyInbox() {
  const { me, config } = useAuth();
  const toast = useToast();
  const q = useMyInbox();
  const domain = config?.inboxDomain ?? null;
  const messages = q.data?.messages ?? [];
  const waiting = messages.filter((m) => m.status === "waiting");
  const rest = messages.filter((m) => m.status !== "waiting");
  const [changing, setChanging] = useState(false);

  return (
    <>
      <BoardHeader title="Inbox" doc="Your inbox" width="max-w-3xl" />
      <main className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-5 sm:px-6">
        <section className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4">
          <div className="text-xs font-semibold text-ink-faint">Your address</div>
          {!domain ? (
            <p className="text-sm text-ink-soft">Personal email addresses aren&apos;t set up on this Gadaboo yet. Use the address on each trip&apos;s inbox page.</p>
          ) : me?.isDemo ? (
            <p className="text-sm text-ink-soft">The demo account can&apos;t have an address. Make your own account to get one.</p>
          ) : me?.username && !changing ? (
            <>
              <div className="flex items-center gap-2 rounded-xl border border-line bg-paper p-2 pl-3">
                <code className="min-w-0 flex-1 truncate font-mono text-sm font-medium select-all" data-testid="my-address">
                  {me.inboxAddress ?? `${me.username}@${domain}`}
                </code>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void navigator.clipboard?.writeText(me.inboxAddress ?? `${me.username}@${domain}`).then(() => toast("Address copied", "ok"))}
                >
                  Copy
                </Button>
              </div>
              <p className="text-sm text-ink-soft">
                Forward flight, train and hotel confirmations, receipts, or links to places you want to go. I read each one, work out which of your trips
                it&apos;s for from the dates and places, and add it. Mail from {me.email ? <span className="font-mono">{me.email}</span> : "the email on your account"}{" "}
                goes straight onto the trip, and I email you what I added. Anything else waits on the trip&apos;s inbox page for you to check.
              </p>
              <p className="text-sm text-ink-soft">
                For one trip in particular, add its name after a plus: <span className="font-mono">{me.username}+japan@{domain}</span>.
              </p>
              <button className="self-start text-xs text-ink-soft hover:underline" onClick={() => setChanging(true)}>
                Change my username
              </button>
            </>
          ) : me?.username ? (
            <UsernameForm domain={domain} onDone={() => setChanging(false)} />
          ) : (
            // Personal addresses aren't given out any more: each trip has its own, which everyone on it can read.
            <p className="text-sm text-ink-soft" data-testid="trip-addresses-instead">
              Each trip has its own email address now, which everyone on the trip can send to and read. Find it on the trip&apos;s Inbox page, from{" "}
              <Link href="/" className="font-medium text-sky hover:underline">
                your trips
              </Link>
              .
            </p>
          )}
        </section>

        {q.isLoading ? <Spinner /> : q.error ? <ErrorNote error={q.error} /> : null}
        {q.data ? (
          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold">Waiting for a trip {waiting.length ? `(${waiting.length})` : ""}</h2>
            {waiting.length ? (
              <ol className="space-y-3">
                {waiting.map((m) => (
                  <HeldCard key={m.id} message={m} trips={q.data.trips} />
                ))}
              </ol>
            ) : (
              <p className="rounded-2xl border border-dashed border-line bg-card px-5 py-6 text-center text-sm text-ink-soft">
                Nothing waiting. When I can&apos;t tell which trip an email is for, it waits here for you to pick.
              </p>
            )}
            {rest.length ? (
              <>
                <h2 className="mt-2 text-sm font-semibold text-ink-soft">Done</h2>
                <ol className="space-y-3">
                  {rest.map((m) => (
                    <HeldCard key={m.id} message={m} trips={q.data.trips} />
                  ))}
                </ol>
              </>
            ) : null}
          </section>
        ) : null}
      </main>
    </>
  );
}

export default function MyInboxPage() {
  return (
    <RequireAuth>
      <MyInbox />
    </RequireAuth>
  );
}
