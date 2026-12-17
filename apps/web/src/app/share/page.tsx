"use client";

import { acceptAttribute, INBOX_UPLOAD, type InboxItem } from "@gadaboo/contracts";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SeedStartForm } from "@/components/seed-start";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Button, ErrorNote, Spinner } from "@/components/ui";
import { api, upload } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { prepareUploads } from "@/lib/image-resize";
import { useTrips } from "@/lib/queries";
import { EMPTY_SHARE, forgetShare, receivedShare, shareableTrips, shareProblem, shareRequest, sharedFromParams, sharedText, type Shared } from "@/lib/share-target";

const NEW_TRIP = "new";

/**
 * Share to Gadaboo (spec feature 5). Another app's share sheet opens this page with a TikTok, an Instagram post, a
 * photo or a PDF (the manifest's share_target, through the service worker). Pick a trip and it goes to that trip's
 * inbox, read like a paste or an upload; or start a new trip from it.
 */
export default function SharePage() {
  const [shared, setShared] = useState<Shared | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("failed") === "1") setFailed(true);
    if (params.get("received") === "1") {
      receivedShare()
        .then((got) => setShared(got ?? EMPTY_SHARE))
        .catch(() => {
          setFailed(true);
          setShared(EMPTY_SHARE);
        });
    } else setShared(sharedFromParams(params));
  }, []);

  return (
    <>
      <BoardHeader eyebrow="Share to Gadaboo" title="Add to a trip" doc="Share to Gadaboo" width="max-w-2xl" />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 sm:px-6">
        {failed ? <p className="text-sm text-err">That share didn&apos;t come through. Paste the link or choose the file below.</p> : null}
        {shared ? <ShareForm shared={shared} /> : <Spinner />}
      </main>
    </>
  );
}

function ShareForm({ shared }: { shared: Shared }) {
  const router = useRouter();
  const toast = useToast();
  const { status, me } = useAuth();
  const trips = useTrips();
  const [text, setText] = useState(() => sharedText(shared));
  const [files, setFiles] = useState<File[]>(shared.files);
  const [target, setTarget] = useState<string>("");
  const picker = useRef<HTMLInputElement>(null);
  const signedIn = status === "signedIn" && !me?.isDemo;
  const choices = signedIn ? shareableTrips(trips.data ?? []) : [];
  // The soonest trip is the likeliest; with none, a new trip.
  const chosen = target || (trips.data ? (choices[0]?.id ?? NEW_TRIP) : signedIn && !trips.error ? "" : NEW_TRIP);
  const problem = shareProblem(text, files);

  const send = useMutation({
    mutationFn: async (tripId: string) => {
      const request = shareRequest(tripId, text, files);
      if (!request) throw new Error("Nothing to send. Paste a link or choose a file.");
      if (request.kind === "paste") return api<InboxItem[]>(request.path, { method: "POST", body: request.body });
      const ready = await prepareUploads(request.files);
      const form = new FormData();
      for (const f of ready) form.append("files", f, f.name);
      if (request.text) form.append("text", request.text);
      return upload<InboxItem[]>(request.path, form);
    },
    onSuccess: async (items, tripId) => {
      await forgetShare().catch(() => undefined);
      const added = items.filter((i) => i.status === "applied").length;
      toast(added ? `Added ${added} thing${added === 1 ? "" : "s"} to the trip.` : "Sent to the trip's inbox. Have a look there.", "ok");
      router.push(`/trips/${tripId}/inbox`);
    },
  });

  const shareBox = (
    <div className="space-y-3">
      <label htmlFor="share-text" className="block text-xs font-medium uppercase tracking-wide text-ink-soft">
        What you shared
      </label>
      <textarea
        id="share-text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="Paste a link or a note."
        className="w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-ink-faint"
        data-testid="share-text"
      />
      {files.length ? (
        <ul className="space-y-1" aria-label="Files">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded-lg bg-paper px-3 py-1.5 text-sm">
              <span className="truncate">{f.name}</span>
              <button type="button" className="text-xs text-ink-soft underline-offset-2 hover:text-ink hover:underline" onClick={() => setFiles((list) => list.filter((_, j) => j !== i))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button size="sm" onClick={() => picker.current?.click()} disabled={files.length >= INBOX_UPLOAD.maxFiles}>
        Add a photo or PDF
      </Button>
      <input
        ref={picker}
        type="file"
        multiple
        accept={acceptAttribute(INBOX_UPLOAD.accept)}
        className="sr-only"
        tabIndex={-1}
        aria-label="Add photos or PDFs"
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])];
          e.target.value = "";
          setFiles((list) => [...list, ...picked]);
        }}
      />
      {problem && (text.trim() || files.length) ? (
        <p className="text-sm text-err" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );

  return (
    <section className="ticket space-y-3 p-4 sm:p-5" aria-label="Which trip">
      <h2 className="text-base font-semibold">Which trip is it for?</h2>
      {signedIn && trips.isPending ? <Spinner /> : null}
      {trips.error ? <ErrorNote error={trips.error} /> : null}
      <div className="space-y-1.5" role="radiogroup" aria-label="Trip">
        {choices.map((t) => (
          <TripChoice key={t.id} id={t.id} label={t.name} on={chosen === t.id} onPick={setTarget} />
        ))}
        <TripChoice id={NEW_TRIP} label="New trip" detail="Start a trip from this" on={chosen === NEW_TRIP} onPick={setTarget} />
      </div>
      {chosen === NEW_TRIP ? (
        <div className="border-t border-line pt-3">
          {files.length > 1 ? <p className="mb-2 text-xs text-ink-soft">A new trip starts from the first file.</p> : null}
          <SeedStartForm initial={{ text, file: files[0] ?? null }} onRead={() => void forgetShare().catch(() => undefined)} />
        </div>
      ) : chosen ? (
        <div className="space-y-3 border-t border-line pt-3">
          {shareBox}
          <Button variant="primary" disabled={Boolean(problem) || send.isPending} onClick={() => send.mutate(chosen)} data-testid="share-send">
            {send.isPending ? "Sending…" : "Add to this trip"}
          </Button>
          <p className="text-xs text-ink-faint">It goes to the trip&apos;s inbox. Gadaboo reads it and adds tickets, hotels and ideas.</p>
          {send.error ? <ErrorNote error={send.error} /> : null}
        </div>
      ) : null}
      {!signedIn && status !== "loading" ? (
        <details className="border-t border-line pt-3">
          <summary className="cursor-pointer text-sm text-ink-soft hover:text-ink">Have an account? Sign in to add it to one of your trips</summary>
          <div className="mt-3">
            <RequireAuth compact>{null}</RequireAuth>
          </div>
        </details>
      ) : null}
    </section>
  );
}

function TripChoice({ id, label, detail, on, onPick }: { id: string; label: string; detail?: string; on: boolean; onPick: (id: string) => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={() => onPick(id)}
      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left text-sm transition-colors ${on ? "border-ink bg-paper ring-1 ring-ink" : "border-line hover:border-ink-faint"}`}
      data-testid={`share-trip-${id}`}
    >
      <span className="font-medium">{label}</span>
      {detail ? <span className="text-xs text-ink-soft">{detail}</span> : null}
    </button>
  );
}
