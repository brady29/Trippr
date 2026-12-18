"use client";

import { acceptAttribute, canUndoInbox, hasRole, INBOX_UPLOAD, type City, type InboxItem, type InboxMessage, type InboxMessageMeta, type InboxResult, type InboxSuggestion, type InstagramStatus, type StopView, type TelegramStatus } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useRef, useState } from "react";
import { useConfirm } from "@/components/confirm";
import { MapsLink } from "@/components/maps-link";
import { PlaceLinks } from "@/components/place-links";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Button, buttonClass, ErrorNote, Select, Spinner } from "@/components/ui";
import { api, upload } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useChatUnread } from "@/lib/chat";
import { prepareUploads } from "@/lib/image-resize";
import { inboxGroups, itemNote, sentBy, suggestionFacts, uploadProblem } from "@/lib/inbox";
import { keys, useRoute, useTrip } from "@/lib/queries";
import { routeHref } from "@/lib/routes";

const KIND_LABEL: Record<InboxItem["kind"], string> = { leg: "Ticket", stay: "Hotel", activity: "Idea", expense: "Expense", unknown: "Message" };
const STATUS: Record<InboxItem["status"], { label: string; style: string }> = {
  applied: { label: "Added", style: "bg-ok/15 text-ok" },
  pending: { label: "Waiting", style: "bg-warn/15 text-warn" },
  failed: { label: "Needs a look", style: "bg-err/15 text-err" },
  dismissed: { label: "Dismissed", style: "bg-paper-2 text-ink-faint" },
  undone: { label: "Undone", style: "bg-paper-2 text-ink-faint" },
};
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Everyone on the trip reads the inbox; the page asks once it knows they're on the trip. */
function useInbox(tripId: string, allowed: boolean) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: ["inbox", tripId],
    queryFn: () => api<InboxResult>(`/trips/${tripId}/inbox`),
    enabled: ready && allowed,
  });
}

function useInboxRefresh(tripId: string) {
  const qc = useQueryClient();
  return () => {
    for (const key of [["inbox", tripId], ["route"], ["bookings"], ["library"], ["trip-activities"], ["hotels"], ["areas"], ["graph"], keys.trip(tripId)]) {
      void qc.invalidateQueries({ queryKey: key });
    }
  };
}

/** The links the place lookup found for an idea, as the activity will show them. */
function FoundLinks({ s, cities }: { s: Extract<InboxSuggestion, { kind: "activity" }>; cities: Map<string, City> }) {
  const p = s.place;
  if (!p) return null;
  const city = s.cityCode ? cities.get(s.cityCode) : undefined;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <PlaceLinks
        activity={{
          title: p.placeName || s.title,
          cityName: city?.name ?? s.cityCode ?? "",
          countryIso: city?.countryIso ?? null,
          address: p.address,
          lat: p.lat,
          lon: p.lon,
          url: s.url,
          website: p.website,
          ticketUrl: p.ticketUrl,
          reserveUrl: p.reserveUrl,
          mapsUrl: p.mapsUrl,
        }}
      />
      {p.placeStatus === "check" ? <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[10px] font-semibold text-warn">Check the pin</span> : null}
      {p.placeStatus === "not_found" ? <span className="text-ink-faint">Not on the map yet</span> : null}
    </div>
  );
}

/** "Finding the place…" while the lookup runs; "Couldn't find the place" with a retry when it gave up. */
function LookupState({ item, tripId, canEdit }: { item: InboxItem; tripId: string; canEdit: boolean }) {
  const refresh = useInboxRefresh(tripId);
  const toast = useToast();
  const retry = useMutation({
    mutationFn: () => api<InboxItem>(`/inbox/${item.id}/lookup`, { method: "POST" }),
    onSuccess: (updated) => {
      refresh();
      toast(updated.lookup === "done" ? "Found it" : "I still couldn't find the place", updated.lookup === "done" ? "ok" : "error");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't work", "error"),
  });
  if (item.lookup === "pending" || retry.isPending) return <Spinner label="Finding the place…" />;
  if (item.lookup !== "failed" || item.status === "dismissed") return null;
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-ink-soft" data-testid="inbox-lookup-failed">
      <span>I couldn&apos;t find the place.</span>
      {canEdit ? (
        <button onClick={() => retry.mutate()} className="font-medium text-sky hover:underline">
          Try again
        </button>
      ) : null}
    </p>
  );
}

function Details({ s, canSeePrivate, cities }: { s: InboxSuggestion; canSeePrivate: boolean; cities: Map<string, City> }) {
  const shown = suggestionFacts(s, canSeePrivate);
  return (
    <>
      {shown.length ? <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-soft">{shown.map((b, i) => <span key={i}>{b}</span>)}</div> : null}
      {s.kind === "activity" && (s.note || s.url) ? (
        <div className="flex items-start gap-3 text-xs">
          {s.thumbnailUrl ? (
            <img src={s.thumbnailUrl} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" referrerPolicy="no-referrer" />
          ) : null}
          <div className="min-w-0 space-y-0.5">
            {s.note ? <p className="text-ink-soft">{s.note}</p> : null}
            {s.url && !s.place ? (
              <a href={s.url} target="_blank" rel="noopener noreferrer" className="block truncate text-sky hover:underline">
                {s.url}
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
      {s.kind === "activity" ? <FoundLinks s={s} cities={cities} /> : null}
      {s.kind === "stay" ? <MapsLink name={s.hotelName} near={s.place?.address ?? s.areaName ?? undefined} className="text-xs" /> : null}
      {s.kind === "stay" && s.place?.website ? (
        <a href={s.place.website} target="_blank" rel="noopener noreferrer" className="text-xs text-sky hover:underline">
          Hotel website
        </a>
      ) : null}
    </>
  );
}

const SOURCE_LABEL: Record<InboxMessageMeta["source"], string> = {
  email: "Email",
  paste: "Pasted",
  upload: "Uploaded",
  telegram: "Telegram",
  instagram: "Instagram",
  seed: "Trip setup",
};

/** The message an item came from, as it was sent: who from, the subject, the files with it and the text. */
function MessageView({ tripId, meta }: { tripId: string; meta: InboxMessageMeta }) {
  const q = useQuery({
    queryKey: ["inbox-message", tripId, meta.id],
    queryFn: () => api<InboxMessage>(`/trips/${tripId}/inbox/messages/${encodeURIComponent(meta.id)}`),
    staleTime: Infinity,
  });
  return (
    <div className="rounded-xl border border-line bg-paper p-3 text-sm" data-testid="inbox-message">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-ink-faint">From</dt>
        <dd className="min-w-0 truncate">
          {meta.fromName && meta.from ? `${meta.fromName} <${meta.from}>` : (meta.fromName ?? meta.from ?? "Someone")}
          <span className="text-ink-faint"> · {SOURCE_LABEL[meta.source]}</span>
        </dd>
        {meta.subject ? (
          <>
            <dt className="text-ink-faint">Subject</dt>
            <dd className="min-w-0 font-medium">{meta.subject}</dd>
          </>
        ) : null}
        <dt className="text-ink-faint">Received</dt>
        <dd>{when(meta.receivedAt)}</dd>
        {meta.attachments.length ? (
          <>
            <dt className="text-ink-faint">Files</dt>
            <dd className="min-w-0">{meta.attachments.join(", ")}</dd>
          </>
        ) : null}
      </dl>
      <div className="mt-2 border-t border-line pt-2">
        {q.isPending ? <Spinner label="Opening the message…" /> : null}
        {q.error ? <ErrorNote error={q.error} /> : null}
        {q.data ? (
          q.data.text.trim() ? (
            <p className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words text-ink-soft">{q.data.text}</p>
          ) : (
            <p className="text-ink-faint">No text, only the files.</p>
          )
        ) : null}
      </div>
    </div>
  );
}

function ItemCard({
  item,
  tripId,
  stops,
  canSeePrivate,
  canEdit,
  message,
  routeId,
}: {
  item: InboxItem;
  tripId: string;
  stops: StopView[];
  canSeePrivate: boolean;
  canEdit: boolean;
  /** The message it came from, when it was kept (messages are kept from when the inbox became the trip's). */
  message?: InboxMessageMeta;
  routeId?: string;
}) {
  const [reading, setReading] = useState(false);
  const note = itemNote(item, canEdit);
  const refresh = useInboxRefresh(tripId);
  const toast = useToast();
  const [stopId, setStopId] = useState(item.stopId ?? "");
  const [cityCode, setCityCode] = useState(item.suggestion?.kind === "activity" ? (item.suggestion.cityCode ?? "") : "");
  const accept = useMutation({
    mutationFn: () =>
      api<InboxItem>(`/inbox/${item.id}/accept`, {
        method: "POST",
        body: item.kind === "activity" ? (cityCode ? { cityCode } : {}) : stopId ? { stopId } : {},
      }),
    onSuccess: (updated) => {
      refresh();
      toast(updated.status === "applied" ? (updated.note ?? "Added") : (updated.note ?? "That didn't work"), updated.status === "applied" ? "ok" : "error");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't work", "error"),
  });
  const dismiss = useMutation({
    mutationFn: () => api<InboxItem>(`/inbox/${item.id}/dismiss`, { method: "POST" }),
    onSuccess: refresh,
  });
  const undo = useMutation({
    mutationFn: () => api<InboxItem>(`/inbox/${item.id}/undo`, { method: "POST" }),
    onSuccess: (updated) => {
      refresh();
      toast(updated.note ?? "Taken off the trip", "ok");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "That didn't work", "error"),
  });
  const open = item.status === "pending" || item.status === "failed";
  const cityMap = new Map(stops.map((s) => [s.city.code, s.city]));
  const cities = [...cityMap.values()];
  const status = STATUS[item.status];

  return (
    <li className="ticket flex flex-col gap-2 p-3 sm:p-4" data-testid="inbox-item" data-status={item.status} data-kind={item.kind}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-board px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-amber">{KIND_LABEL[item.kind]}</span>
        <span className="min-w-0 flex-1 font-semibold">{item.summary}</span>
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${status.style}`}>{status.label}</span>
      </div>
      {item.suggestion ? <Details s={item.suggestion} canSeePrivate={canSeePrivate} cities={cityMap} /> : null}
      <LookupState item={item} tripId={tripId} canEdit={canEdit} />
      {note ? <p className={`text-xs ${item.status === "failed" ? "text-err" : "text-ink-soft"}`}>{note}</p> : null}
      {item.status === "applied" && item.kind === "stay" && item.stopId && routeId && item.note?.includes("The booking is") ? (
        <Link href={routeHref(tripId, routeId, `stop-${item.stopId}`)} className="text-xs font-medium text-sky hover:underline" data-testid="fit-plan-link">
          Fit the plan to this booking
        </Link>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-faint">
        <span>{sentBy(item)}</span>
        {item.subject ? <span className="truncate">“{item.subject}”</span> : null}
        <span>{when(item.receivedAt)}</span>
        {item.stopLabel && item.status === "applied" ? <span>→ {item.stopLabel}</span> : null}
        {item.appliedBy && item.status === "applied" ? <span>added by {item.appliedBy}</span> : null}
        {message ? (
          <button
            onClick={() => setReading((r) => !r)}
            aria-expanded={reading}
            className="font-medium text-sky hover:underline"
            data-testid="inbox-read-message"
          >
            {reading ? "Hide the message" : item.source === "email" ? "Read the email" : "Read the message"}
          </button>
        ) : null}
      </div>
      {reading && message ? <MessageView tripId={tripId} meta={message} /> : null}
      {!canEdit ? null : open && item.kind !== "unknown" ? (
        <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {item.kind === "activity" ? (
            <Select aria-label="City for this idea" value={cityCode} onChange={(e) => setCityCode(e.target.value)} className="h-8 text-xs">
              <option value="">Pick a city</option>
              {cities.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
              {cityCode && !cities.some((c) => c.code === cityCode) ? <option value={cityCode}>{cityCode}</option> : null}
            </Select>
          ) : (
            <Select aria-label="Stop to add it to" value={stopId} onChange={(e) => setStopId(e.target.value)} className="h-8 text-xs">
              <option value="">Pick a stop</option>
              {stops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.order + 1}. {s.city.name} ({s.arrive})
                </option>
              ))}
            </Select>
          )}
          <Button
            onClick={() => accept.mutate()}
            disabled={accept.isPending || (item.kind === "activity" ? !cityCode : !stopId)}
            variant="primary"
            size="sm"
          >
            {accept.isPending ? "Adding…" : "Add to trip"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => dismiss.mutate()} disabled={dismiss.isPending}>
            Discard
          </Button>
        </div>
      ) : open ? (
        <div className="mt-1 border-t border-line pt-3">
          <Button size="sm" variant="ghost" onClick={() => dismiss.mutate()} disabled={dismiss.isPending}>
            Discard
          </Button>
        </div>
      ) : canUndoInbox(item) ? (
        <div className="mt-1 border-t border-line pt-3">
          <Button size="sm" variant="ghost" onClick={() => undo.mutate()} disabled={undo.isPending} data-testid="inbox-undo">
            {undo.isPending ? "Undoing…" : "Undo"}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function PasteBox({ tripId, linksOnly, canEdit }: { tripId: string; linksOnly: boolean; canEdit: boolean }) {
  const [text, setText] = useState("");
  const refresh = useInboxRefresh(tripId);
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const done = (items: InboxItem[]) => {
    setText("");
    refresh();
    const added = items.filter((i) => i.status === "applied").length;
    toast(
      added
        ? `Added ${added} thing${added === 1 ? "" : "s"} to the trip`
        : canEdit
          ? "I've read it. Have a look in the inbox below."
          : "Sent to the trip's inbox. An editor will add it.",
      "ok",
    );
  };
  const paste = useMutation({
    mutationFn: () => api<InboxItem[]>(`/trips/${tripId}/inbox`, { method: "POST", body: { text } }),
    onSuccess: done,
    onError: (e) => toast(e instanceof Error ? e.message : "I couldn't read that", "error"),
  });
  // Photos and PDFs, read like an emailed message's attachments. Photos are made smaller first; any text in the box goes with them.
  const send = useMutation({
    mutationFn: async (files: File[]) => {
      const ready = await prepareUploads(files);
      const problem = uploadProblem(ready);
      if (problem) throw new Error(problem);
      const form = new FormData();
      for (const f of ready) form.append("files", f, f.name);
      if (text.trim()) form.append("text", text);
      return upload<InboxItem[]>(`/trips/${tripId}/inbox/upload`, form);
    },
    onSuccess: done,
    onError: (e) => toast(e instanceof Error ? e.message : "I couldn't read that", "error"),
  });
  const busy = paste.isPending || send.isPending;
  const pick = (list: FileList | null) => {
    const files = [...(list ?? [])];
    if (fileInput.current) fileInput.current.value = "";
    if (!files.length) return;
    if (files.length > INBOX_UPLOAD.maxFiles) return toast(uploadProblem(files) ?? "", "error");
    send.mutate(files);
  };
  return (
    <form
      className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) paste.mutate();
      }}
    >
      {/* The box promises only what this Gadaboo can read: where bookings can't be read yet, it asks for links. */}
      <label htmlFor="inbox-paste" className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-faint">
        {linksOnly ? "Paste a link" : "Paste a confirmation or a link"}
      </label>
      <textarea
        id="inbox-paste"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder={
          linksOnly
            ? "Paste a TikTok, Instagram or YouTube link, or the page of somewhere you want to go."
            : "Paste a booking confirmation email, a TikTok, Instagram or YouTube link, or a note like “Shibuya Sky in Tokyo looks amazing”."
        }
        className="w-full flex-1 rounded-xl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-ink-faint"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
          {paste.isPending ? "Reading…" : "Read it"}
        </Button>
        {linksOnly ? null : (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()} data-testid="inbox-upload">
              {send.isPending ? "Uploading…" : "Upload"}
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={acceptAttribute(INBOX_UPLOAD.accept)}
              className="sr-only"
              tabIndex={-1}
              aria-label="Upload photos or PDFs"
              onChange={(e) => pick(e.target.files)}
            />
          </>
        )}
        <span className="text-xs text-ink-faint">
          {linksOnly
            ? "I'll turn each link into an idea in its city's activities."
            : "I'll put tickets and hotels on the matching stop, and ideas in that city's activities. Upload takes up to 3 photos or PDFs."}
          {canEdit ? "" : " An editor checks what you send before it goes on the trip."}
        </span>
      </div>
    </form>
  );
}

/**
 * The Instagram bot: each member messages Gadaboo's Instagram account once
 * with their code, then shares Reels and posts to it, captions and all.
 */
function InstagramPanel({ tripId }: { tripId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const ready = useAuth().status === "signedIn";
  const q = useQuery({ queryKey: ["instagram", tripId], queryFn: () => api<InstagramStatus>(`/trips/${tripId}/instagram`), enabled: ready });
  const set = (data: InstagramStatus) => qc.setQueryData(["instagram", tripId], data);
  const newCode = useMutation({
    mutationFn: () => api<InstagramStatus>(`/trips/${tripId}/instagram/code`, { method: "POST" }),
    onSuccess: (d) => {
      set(d);
      toast("New code made. The old one no longer links accounts.", "ok");
    },
  });
  const unlink = useMutation({
    mutationFn: (igsid: string) => api<InstagramStatus>(`/trips/${tripId}/instagram/accounts/${encodeURIComponent(igsid)}`, { method: "DELETE" }),
    onSuccess: (d) => {
      set(d);
      toast("That Instagram account no longer sends to the trip.", "ok");
    },
  });
  const t = q.data;
  const handle = t?.username ? `@${t.username}` : "Gadaboo on Instagram";
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4 lg:col-span-2" data-testid="instagram-panel">
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-faint">
        <svg viewBox="0 0 24 24" className="h-4 w-4 text-accent" aria-hidden fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
        </svg>
        Share from Instagram
      </div>
      {q.isPending ? <Spinner /> : null}
      {t && !t.enabled ? (
        <p className="text-sm text-ink-soft" data-testid="instagram-off">
          Not available yet: Gadaboo&apos;s Instagram account isn&apos;t connected. Once it is, you can send Reels to it straight from Instagram, and
          they&apos;ll land here with their captions.
        </p>
      ) : null}
      {t?.enabled ? (
        <>
          <p className="text-sm text-ink-soft">
            Send Reels and posts to {handle} with Instagram&apos;s Share button, the same way you&apos;d send them to a friend. I read the caption to work out
            the place and reply with what I added. Each of you links your own Instagram once.
          </p>
          {t.code ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-ink-soft">Message {handle} this code (it works once, for a week):</span>
              <code className="select-all rounded bg-paper px-1.5 py-0.5 font-mono text-sm text-ink" data-testid="instagram-code">
                {t.code}
              </code>
              <Button size="sm" variant="primary" onClick={() => void navigator.clipboard?.writeText(t.code!).then(() => toast("Code copied", "ok"))}>
                Copy
              </Button>
              {t.dmLink ? (
                <a href={t.dmLink} target="_blank" rel="noreferrer" className={buttonClass({ size: "sm" })}>
                  Open Instagram
                </a>
              ) : null}
              <button className="text-xs text-ink-soft hover:underline" onClick={() => newCode.mutate()} disabled={newCode.isPending}>
                New code
              </button>
            </div>
          ) : null}
          {t.accounts.length ? (
            <ul className="space-y-1.5 border-t border-line pt-2" aria-label="Linked Instagram accounts">
              {t.accounts.map((a) => (
                <li key={a.igsid} className="flex flex-wrap items-center gap-2 text-sm" data-testid="instagram-account">
                  <span className="font-medium">{a.username ? `@${a.username}` : (a.name ?? "An Instagram account")}</span>
                  <span className="text-xs text-ink-faint">linked by {a.linkedBy ?? "someone"}</span>
                  <button className="ml-auto text-xs text-err hover:underline" onClick={() => unlink.mutate(a.igsid)} disabled={unlink.isPending}>
                    Unlink
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="border-t border-line pt-2 text-xs text-ink-faint">No Instagram accounts linked yet.</p>
          )}
        </>
      ) : null}
    </div>
  );
}

/**
 * The Telegram bot: add it to the group chat (or message it) with this
 * member's code, and shared reels and links land in the Inbox.
 */
function TelegramPanel({ tripId }: { tripId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const ready = useAuth().status === "signedIn";
  const q = useQuery({ queryKey: ["telegram", tripId], queryFn: () => api<TelegramStatus>(`/trips/${tripId}/telegram`), enabled: ready });
  const set = (data: TelegramStatus) => qc.setQueryData(["telegram", tripId], data);
  const newCode = useMutation({
    mutationFn: () => api<TelegramStatus>(`/trips/${tripId}/telegram/code`, { method: "POST" }),
    onSuccess: (d) => {
      set(d);
      toast("New code made. The old one no longer links chats.", "ok");
    },
  });
  const unlink = useMutation({
    mutationFn: (chatId: string) => api<TelegramStatus>(`/trips/${tripId}/telegram/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" }),
    onSuccess: (d) => {
      set(d);
      toast("That chat no longer sends to the trip.", "ok");
    },
  });
  // "Mirror chat" (feature 7): a linked group and trip chat copy each other. Only when trip chat is on.
  const chatOn = Boolean(useChatUnread(tripId).data?.enabled);
  const mirror = useMutation({
    mutationFn: ({ chatId, on }: { chatId: string; on: boolean }) =>
      api<{ chatId: string; mirror: boolean }>(`/trips/${tripId}/telegram/chats/${encodeURIComponent(chatId)}/mirror`, { method: "PUT", body: { on } }),
    onSuccess: (r) => {
      qc.setQueryData<TelegramStatus>(["telegram", tripId], (old) => (old ? { ...old, chats: old.chats.map((c) => (c.chatId === r.chatId ? { ...c, mirror: r.mirror } : c)) } : old));
      toast(r.mirror ? "Trip chat and this group now copy each other." : "Mirror chat is off for this group.", "ok");
    },
    onError: (e) => toast(e instanceof Error ? e.message : "Something went wrong", "error"),
  });
  const t = q.data;
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4 lg:col-span-2" data-testid="telegram-panel">
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-faint">
        <svg viewBox="0 0 24 24" className="h-4 w-4 text-sky" aria-hidden fill="currentColor">
          <path d="M21.5 4.2 2.9 11.4c-1 .4-1 1.8.1 2.1l4.6 1.4 1.8 5.6c.3.9 1.4 1.1 2 .4l2.6-2.6 4.8 3.5c.8.6 1.9.1 2.1-.9l3-14.6c.2-1.1-.8-2-1.9-1.6ZM9.6 14.4l8.3-7.2-6.4 8.8-.4 3.1-1.5-4.7Z" />
        </svg>
        Share from Telegram
      </div>
      {q.isPending ? <Spinner /> : null}
      {t && !t.enabled ? (
        <p className="text-sm text-ink-soft" data-testid="telegram-off">
          Not available yet: Gadaboo&apos;s Telegram bot isn&apos;t connected. Once it is, you can add it to your group chat and share reels and links there,
          and they&apos;ll land here.
        </p>
      ) : null}
      {t?.enabled ? (
        <>
          <p className="text-sm text-ink-soft">
            Add the bot to your group chat, or message it, and share reels, TikToks and links from any app. In a group it only reads messages with a link,
            a command, or a mention, and it replies with what it added.
          </p>
          {t.code ? (
            <div className="flex flex-wrap items-center gap-2">
              {t.groupLink ? (
                <a href={t.groupLink} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-lg bg-accent px-3 text-sm font-medium text-on-accent hover:bg-accent-hover">
                  Add to a group
                </a>
              ) : null}
              {t.directLink ? (
                <a href={t.directLink} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-lg border border-line px-3 text-sm font-medium hover:border-ink-faint">
                  Message the bot
                </a>
              ) : null}
              <span className="text-xs text-ink-soft">
                or send <code className="select-all rounded bg-paper px-1.5 py-0.5 font-mono text-ink" data-testid="telegram-code">/start {t.code}</code>
                {t.botUsername ? <> to @{t.botUsername}</> : null}
              </span>
              <button className="text-xs text-ink-soft hover:underline" onClick={() => newCode.mutate()} disabled={newCode.isPending}>
                New code
              </button>
            </div>
          ) : null}
          {t.chats.length ? (
            <ul className="space-y-1.5 border-t border-line pt-2" aria-label="Linked chats">
              {t.chats.map((c) => (
                <li key={c.chatId} className="flex flex-wrap items-center gap-2 text-sm" data-testid="telegram-chat">
                  <span className="font-medium">{c.title ?? (c.kind === "group" ? "A group" : "A direct chat")}</span>
                  <span className="text-xs text-ink-faint">
                    {c.kind === "group" ? "group" : "direct"} · linked by {c.linkedBy ?? "someone"}
                  </span>
                  {chatOn && c.kind === "group" ? (
                    <label className="ml-auto flex items-center gap-1.5 text-xs text-ink-soft" title="Trip chat goes to the group, and group messages that mention the bot come into trip chat">
                      <input type="checkbox" checked={Boolean(c.mirror)} disabled={mirror.isPending} onChange={(e) => mirror.mutate({ chatId: c.chatId, on: e.target.checked })} data-testid="telegram-mirror" />
                      Mirror chat
                    </label>
                  ) : null}
                  <button className={`${chatOn && c.kind === "group" ? "" : "ml-auto "}text-xs text-err hover:underline`} onClick={() => unlink.mutate(c.chatId)} disabled={unlink.isPending}>
                    Unlink
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="border-t border-line pt-2 text-xs text-ink-faint">No chats linked yet.</p>
          )}
        </>
      ) : null}
    </div>
  );
}

function AddressPanel({ tripId, data, isOwner }: { tripId: string; data: InboxResult; isOwner: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const rotate = useMutation({
    mutationFn: () => api<{ address: string | null }>(`/trips/${tripId}/inbox/address`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["inbox", tripId] });
      toast("New address made. The old one no longer works.", "ok");
    },
  });
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4">
      <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-faint">The trip&apos;s email address</div>
      {data.address ? (
        <>
          <div className="flex items-center gap-2 rounded-xl border border-line bg-paper p-2 pl-3">
            <code className="min-w-0 flex-1 truncate font-mono text-sm font-medium select-all" data-testid="inbox-address">
              {data.address}
            </code>
            <Button size="sm" variant="primary" onClick={() => void navigator.clipboard?.writeText(data.address!).then(() => toast("Address copied", "ok"))}>
              Copy
            </Button>
          </div>
          <p className="text-sm text-ink-soft">
            Everyone on the trip can forward booking confirmations and receipts here, or send links to TikToks, Reels and YouTube videos, and everyone
            can read what comes in. Mail from an editor&apos;s Gadaboo email is added straight away; anything else waits below for an editor to check.
          </p>
          {isOwner ? (
            <button
              className="self-start text-xs text-ink-soft hover:underline"
              onClick={async () => {
                const yes = await confirm({
                  title: "Make a new address?",
                  body: "The current one will stop working: anything forwarded to it after this is lost.",
                  confirmLabel: "Make a new address",
                });
                if (yes) rotate.mutate();
              }}
            >
              Make a new address
            </button>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-ink-soft">Forwarding by email isn&apos;t available yet. Paste confirmations and links in the box here instead.</p>
      )}
      <p className="mt-auto border-t border-line pt-2 text-xs text-ink-faint">
        {data.reader === "gemini"
          ? data.lookup
            ? "Gemini reads each message for tickets, hotels and places to go, then looks up each place's website, tickets, Google Maps page and pin."
            : "Gemini reads each message for tickets, hotels and places to go."
          : "I turn links into activity ideas. I can't read tickets and hotels out of confirmation emails yet."}
      </p>
    </div>
  );
}

function CurrentStops({ routeId, children }: { routeId: string; children: (stops: StopView[]) => React.ReactNode }) {
  const route = useRoute(routeId);
  return <>{children(route.data?.stops ?? [])}</>;
}

function Inbox({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const q = useInbox(tripId, Boolean(trip.data));
  const canEdit = q.data?.canEdit ?? (trip.data ? hasRole(trip.data.role, "editor") : false);
  const messages = new Map((q.data?.messages ?? []).map((m) => [m.id, m]));
  const items = q.data?.items ?? [];
  const { waiting, done, added } = inboxGroups(items);
  const currentRouteId = trip.data?.routes.find((r) => r.isCurrent)?.id ?? trip.data?.routes[0]?.id;

  const list = (stops: StopView[], group: InboxItem[]) => (
    <ol className="space-y-3">
      {group.map((i) => (
        <ItemCard
          key={i.id}
          item={i}
          tripId={tripId}
          stops={stops}
          canSeePrivate={q.data?.canSeePrivate ?? false}
          canEdit={canEdit}
          message={q.data?.canReadMessages ? messages.get(i.messageId) : undefined}
          routeId={currentRouteId}
        />
      ))}
    </ol>
  );

  const body = (stops: StopView[]) => (
    <main className="mx-auto max-w-5xl space-y-7 px-4 py-5 sm:px-6">
      {/* Two ways in, side by side. */}
      <section className="grid gap-4 lg:grid-cols-2" aria-label="Send things to the trip">
        {q.data ? <AddressPanel tripId={tripId} data={q.data} isOwner={trip.data?.role === "owner"} /> : null}
        <PasteBox tripId={tripId} linksOnly={q.data ? q.data.reader !== "gemini" : false} canEdit={canEdit} />
        {/* Linking a chat or an Instagram account sends to the trip for good, so it's for editors. */}
        {canEdit ? <InstagramPanel tripId={tripId} /> : null}
        {canEdit ? <TelegramPanel tripId={tripId} /> : null}
      </section>
      {q.isPending ? <Spinner /> : null}
      {q.error ? <ErrorNote error={q.error} /> : null}
      {q.data ? (
        <>
          <section aria-labelledby="inbox-waiting">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="inbox-waiting" className="text-sm font-semibold">
                Needs a look · {waiting.length}
              </h2>
              {waiting.length ? (
                <span className="text-xs text-ink-soft">
                  {canEdit ? "Check the stop or city, then add it or discard it." : "An editor adds these to the trip, or discards them."}
                </span>
              ) : null}
            </div>
            {waiting.length ? (
              list(stops, waiting)
            ) : (
              <p className="rounded-2xl border border-dashed border-line bg-card px-4 py-6 text-center text-sm text-ink-soft">
                Nothing waiting. New messages show up here.
              </p>
            )}
          </section>
          {done.length ? (
            <section aria-labelledby="inbox-done">
              <h2 id="inbox-done" className="mb-3 text-sm font-semibold">
                Done · {done.length}
              </h2>
              {list(stops, done)}
            </section>
          ) : null}
        </>
      ) : null}
    </main>
  );

  return (
    <>
      <BoardHeader
        eyebrow={`${trip.data?.trip.name ?? "Trip"} · inbox`}
        title="Inbox"
        doc={["Inbox", trip.data?.trip.name]}
        width="max-w-5xl"
        meta={
          q.data ? (
            <>
              <BoardStat label="Waiting" value={waiting.length} />
              <BoardStat label="Added" value={added} />
              <BoardStat
                label="Reads"
                hint="What I can pick out of a forwarded or pasted message"
                value={q.data.reader === "gemini" ? "Tickets, hotels, links" : "Links only"}
              />
            </>
          ) : null
        }
      />
      {currentRouteId ? <CurrentStops routeId={currentRouteId}>{body}</CurrentStops> : body([])}
    </>
  );
}

export default function InboxPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Inbox tripId={tripId} />
    </RequireAuth>
  );
}
