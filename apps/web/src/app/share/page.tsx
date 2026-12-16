"use client";

import type { InboxItem } from "@gadaboo/contracts";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { BoardHeader, RequireAuth } from "@/components/shell";
import { Button, ErrorNote, Select, Spinner } from "@/components/ui";
import { api, upload } from "@/lib/api";
import { prepareUploads } from "@/lib/image-resize";
import { uploadProblem } from "@/lib/inbox";
import { onHandedFiles } from "@/lib/native";
import { useTrips } from "@/lib/queries";
import { shareableTrips, sharedText, takeSharedFiles } from "@/lib/share-target";

/**
 * Share to Gadaboo: what another app shared (a TikTok link, a screenshot, a PDF) lands here, from the web app's share
 * target on Android or the native app's share extension. It goes to a trip's inbox, which reads it as it reads a
 * pasted message or an upload. Starting a new trip from it is feature 5's to add.
 */
function Share() {
  const params = useSearchParams();
  const trips = useTrips();
  const text = useMemo(() => sharedText({ title: params.get("title"), text: params.get("text"), url: params.get("url") }), [params]);
  const [files, setFiles] = useState<File[]>([]);
  const [tripId, setTripId] = useState("");
  const options = shareableTrips(trips.data ?? []);
  const chosen = tripId || options[0]?.id || "";

  useEffect(() => {
    const count = Number(params.get("files") ?? 0);
    if (count > 0) void takeSharedFiles(count).then(setFiles).catch(() => setFiles([]));
  }, [params]);
  // Photos and PDFs shared into the Android app arrive a moment after the page opens.
  useEffect(() => onHandedFiles(setFiles), []);

  const send = useMutation({
    mutationFn: async () => {
      if (files.length) {
        const ready = await prepareUploads(files);
        const problem = uploadProblem(ready);
        if (problem) throw new Error(problem);
        const form = new FormData();
        for (const f of ready) form.append("files", f, f.name);
        if (text) form.append("text", text);
        return upload<InboxItem[]>(`/trips/${chosen}/inbox/upload`, form);
      }
      return api<InboxItem[]>(`/trips/${chosen}/inbox`, { method: "POST", body: { text } });
    },
  });

  const nothing = !text && !files.length;
  return (
    <>
      <BoardHeader eyebrow="Share to Gadaboo" title="Shared" width="max-w-2xl" />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-5 sm:px-6" data-testid="share">
        {nothing ? (
          <p className="rounded-xl bg-paper-2 px-4 py-3 text-sm">Nothing came through. Share a link, a screenshot or a PDF to Gadaboo from another app.</p>
        ) : (
          <section className="ticket space-y-3 p-4 sm:p-5">
            {text ? <p className="whitespace-pre-wrap break-words text-sm" data-testid="share-text">{text}</p> : null}
            {files.length ? (
              <ul className="text-xs text-ink-soft">
                {files.map((f) => (
                  <li key={f.name}>{f.name}</li>
                ))}
              </ul>
            ) : null}
            {trips.isPending ? <Spinner /> : null}
            {send.isSuccess ? (
              <p className="text-sm" data-testid="share-done">
                Sent to the inbox.{" "}
                <Link href={`/trips/${chosen}/inbox`} className="font-medium text-sky hover:underline">
                  See what I read
                </Link>
              </p>
            ) : options.length ? (
              <div className="flex flex-wrap items-end gap-3">
                <label className="grid gap-1 text-xs text-ink-soft">
                  Trip
                  <Select value={chosen} onChange={(e) => setTripId(e.target.value)} aria-label="Trip">
                    {options.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </label>
                <Button variant="primary" onClick={() => send.mutate()} disabled={send.isPending || !chosen} data-testid="share-send">
                  {send.isPending ? "Sending…" : "Add to the trip's inbox"}
                </Button>
              </div>
            ) : trips.data ? (
              <p className="text-sm text-ink-soft">
                You don&apos;t have a trip you can add to yet. <Link href="/" className="text-sky hover:underline">Plan one</Link> first.
              </p>
            ) : null}
            {send.error ? <ErrorNote error={send.error} /> : null}
          </section>
        )}
      </main>
    </>
  );
}

export default function SharePage() {
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <Share />
      </Suspense>
    </RequireAuth>
  );
}
