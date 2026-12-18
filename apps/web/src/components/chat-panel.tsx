"use client";

import {
  acceptAttribute,
  CHAT_MAX_IMAGES,
  CHAT_MAX_TEXT,
  MESSAGE_DELETED,
  type AssistantChangeCard,
  type AssistantProposal,
  type ChangeSetUndoResult,
  type ChatMessage,
  type ChatPage,
  type ChatPerson,
  type ChatProposalResult,
  type ChatRef,
  type ChatTranscript,
  type ChatUnread,
  type FileUrl,
} from "@gadaboo/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, upload } from "@/lib/api";
import { keysAfterChange } from "@/lib/assistant";
import type { Clip } from "@/lib/audio-recorder";
import { useAuth } from "@/lib/auth";
import { CHAT_OPEN, mergeMessage, messageTime, refHref, refsInText, refText } from "@/lib/chat";
import { prepareUploads } from "@/lib/image-resize";
import { useRoute, useTrip } from "@/lib/queries";
import { CameraIcon, XIcon } from "./icons";
import { Button, ErrorNote, Spinner } from "./ui";
import { VoiceButton } from "./voice-button";
import { keys } from "@/lib/query-keys";

const PHOTO_ACCEPT = acceptAttribute(["jpeg", "png", "webp", "heic"]);

/** A chat photo: asks for a short-lived address to show it from. */
function Photo({ fileId }: { fileId: string }) {
  const { data } = useQuery({
    queryKey: keys.file(fileId),
    queryFn: () => api<FileUrl>(`/files/${fileId}`),
    staleTime: 10 * 60_000,
  });
  if (!data) return <div className="h-32 w-32 animate-pulse rounded-lg bg-paper-2" />;
  return (
    <a href={data.url} target="_blank" rel="noreferrer">
      <img src={data.url} alt="Photo in the chat" className="max-h-56 max-w-full rounded-lg object-cover" />
    </a>
  );
}

function Chips({ refs, tripId }: { refs: ChatRef[]; tripId: string }) {
  if (!refs.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {refs.map((r) => (
        <Link
          key={`${r.kind}:${r.id}`}
          href={refHref(tripId, r)}
          className="rounded-full bg-sky/15 px-2 py-0.5 text-xs font-medium text-sky hover:bg-sky/25"
          data-testid="chat-chip"
        >
          #{r.label}
        </Link>
      ))}
    </div>
  );
}

/** Suggested changes and changes made, with who asked. Editors apply or dismiss suggestions, and undo changes. */
function Cards({ message, canApply, onMessage }: { message: ChatMessage; canApply: boolean; onMessage: (m: ChatMessage) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      for (const queryKey of keysAfterChange(message.tripId, { holdsThread: true })) void qc.invalidateQueries({ queryKey });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const decide = (p: AssistantProposal, action: "apply" | "dismiss") =>
    run(`${action}:${p.id}`, async () => {
      const res = await api<ChatProposalResult>(`/messages/${message.id}/proposals/${encodeURIComponent(p.id)}/${action}`, { method: "POST" });
      onMessage(res.message);
    });
  const undo = (c: AssistantChangeCard) =>
    run(`undo:${c.changeSetId}`, async () => {
      const res = await api<ChangeSetUndoResult>(`/changesets/${encodeURIComponent(c.changeSetId)}/undo`, { method: "POST" });
      onMessage({
        ...message,
        changes: message.changes.map((x) =>
          x.changeSetId === c.changeSetId
            ? {
                ...x,
                status: "undone",
                undoneAt: res.changeSet.undoneAt ?? null,
              }
            : x,
        ),
      });
    });
  if (!message.proposals.length && !message.changes.length) return null;
  const asker = message.askedBy?.name;
  return (
    <ul className="mt-2 space-y-2">
      {message.changes.map((c) => (
        <li key={c.changeSetId} className="rounded-xl border border-ok/40 bg-ok/5 px-3 py-2" data-testid="chat-change" data-status={c.status}>
          <div className={`text-sm font-medium ${c.status === "undone" ? "text-ink-faint line-through" : ""}`}>{c.summary}</div>
          <div className="text-xs text-ink-soft">
            {c.status === "undone" ? "Undone." : "Changed."} {asker ? `Asked by ${asker}.` : ""}
          </div>
          {canApply && c.status === "applied" ? (
            <Button size="sm" variant="ghost" className="mt-1" onClick={() => void undo(c)} disabled={busy !== null}>
              {busy === `undo:${c.changeSetId}` ? "Undoing…" : "Undo"}
            </Button>
          ) : null}
        </li>
      ))}
      {message.proposals.map((p) => (
        <li key={p.id} className="rounded-xl border border-line bg-paper px-3 py-2" data-testid="chat-proposal" data-status={p.status}>
          <div className="text-sm font-medium">{p.summary}</div>
          {p.detail ? <div className="text-xs text-ink-soft">{p.detail}</div> : null}
          <div className="text-xs text-ink-soft">
            {p.status === "applied"
              ? "Added to the plan."
              : p.status === "dismissed"
                ? "Not added."
                : p.status === "stale"
                  ? "The plan changed since. Apply checks it again."
                  : p.status === "failed"
                    ? (p.note ?? "Couldn't apply it.")
                    : asker
                      ? `Suggested for ${asker}.`
                      : "Suggested."}
          </div>
          {(p.status === "open" || p.status === "stale") && canApply ? (
            <div className="mt-1.5 flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void decide(p, "apply")} disabled={busy !== null} data-testid="chat-apply">
                {busy === `apply:${p.id}` ? "Adding…" : "Add"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void decide(p, "dismiss")} disabled={busy !== null}>
                Not now
              </Button>
            </div>
          ) : null}
          {(p.status === "open" || p.status === "stale") && !canApply ? <div className="mt-1 text-xs text-ink-faint">An editor can add this.</div> : null}
        </li>
      ))}
      {error ? <ErrorNote error={error} /> : null}
    </ul>
  );
}

function Bubble({
  message,
  mine,
  canDelete,
  canApply,
  tripId,
  onMessage,
}: {
  message: ChatMessage;
  mine: boolean;
  canDelete: boolean;
  canApply: boolean;
  tripId: string;
  onMessage: (m: ChatMessage) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const time = messageTime(message.createdAt);
  const deleted = Boolean(message.deletedAt);

  if (message.kind === "system") {
    return (
      <li className="px-2 text-center text-xs text-ink-faint" data-testid="chat-line">
        {message.author ? <span className="font-medium text-ink-soft">{message.author.name} </span> : null}
        {message.text}
        <Chips refs={message.refs} tripId={tripId} />
      </li>
    );
  }

  const save = async () => {
    if (!editing?.trim()) return;
    setError(null);
    try {
      onMessage(
        await api<ChatMessage>(`/messages/${message.id}`, {
          method: "PATCH",
          body: { text: editing.trim() },
        }),
      );
      setEditing(null);
    } catch (e) {
      setError(e);
    }
  };
  const remove = async () => {
    if (!window.confirm("Delete this message for everyone?")) return;
    try {
      onMessage(await api<ChatMessage>(`/messages/${message.id}`, { method: "DELETE" }));
    } catch (e) {
      setError(e);
    }
  };

  const agent = message.kind === "agent";
  const who = agent ? "Gadaboo" : (message.author?.name ?? (message.telegramName ? `${message.telegramName} (Telegram)` : "Someone"));
  return (
    <li className={`flex flex-col ${mine ? "items-end" : "items-start"}`} data-testid="chat-message" data-kind={message.kind}>
      <div className="mb-0.5 px-1 text-[11px] text-ink-faint">
        {mine ? "You" : who}
        {agent && message.askedBy ? ` for ${message.askedBy.name}` : ""} · {time}
        {message.editedAt && !deleted ? " · edited" : ""}
      </div>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm ${
          deleted
            ? "border border-dashed border-line text-ink-faint italic"
            : mine
              ? "rounded-tr-sm bg-board text-amber-soft"
              : agent
                ? "rounded-tl-sm border border-amber/40 bg-amber/10"
                : "rounded-tl-sm bg-paper-2"
        }`}
      >
        {deleted ? (
          MESSAGE_DELETED
        ) : editing !== null ? (
          <div className="flex flex-col gap-1.5">
            <textarea
              value={editing}
              onChange={(e) => setEditing(e.target.value)}
              maxLength={CHAT_MAX_TEXT}
              rows={3}
              className="w-64 max-w-full rounded-lg border border-line bg-card p-2 text-ink"
              aria-label="Edit your message"
            />
            <div className="flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void save()}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <>
            {message.attachments.length ? (
              <div className="mb-1 flex flex-wrap gap-1">
                {message.attachments.map((a) => (
                  <Photo key={a.fileId} fileId={a.fileId} />
                ))}
              </div>
            ) : null}
            {message.text ? <div className="whitespace-pre-wrap break-words">{message.text}</div> : null}
            {message.streaming && !message.text ? <Spinner label="Gadaboo is writing" /> : null}
            {message.error ? <div className="text-err">{message.error}</div> : null}
            <Chips refs={message.refs} tripId={tripId} />
            <Cards message={message} canApply={canApply} onMessage={onMessage} />
          </>
        )}
      </div>
      {!deleted && editing === null && (mine || canDelete) && message.kind === "member" ? (
        <div className="mt-0.5 flex gap-2 px-1 text-[11px] text-ink-faint">
          {mine ? (
            <button type="button" className="hover:text-ink" onClick={() => setEditing(message.text)}>
              Edit
            </button>
          ) : null}
          <button type="button" className="hover:text-err" onClick={() => void remove()}>
            Delete
          </button>
        </div>
      ) : null}
      {error ? <ErrorNote error={error} /> : null}
    </li>
  );
}

/** The word being typed at the cursor, when it starts with @ or #. */
function trigger(text: string, at: number): { char: "@" | "#"; query: string; start: number } | null {
  const before = text.slice(0, at);
  const m = /(^|\s)([@#])([^\s@#]*)$/.exec(before);
  if (!m) return null;
  return {
    char: m[2] as "@" | "#",
    query: m[3]!.toLowerCase(),
    start: before.length - m[3]!.length - 1,
  };
}

/**
 * Trip chat (feature 7): the group's messages, live, with @mentions, #references to stops, photos and voice. A
 * full screen on phones (the input pinned to the bottom), a panel beside the page on wide screens.
 */
export function ChatPanel({ tripId, onClose }: { tripId: string; onClose?: () => void }) {
  const qc = useQueryClient();
  const { me, status } = useAuth();
  const ready = status === "signedIn";
  const query = useQuery({
    queryKey: keys.chat(tripId),
    queryFn: () => api<ChatPage>(`/trips/${tripId}/chat`),
    enabled: ready,
  });
  const trip = useTrip(tripId);
  const routeId = (trip.data?.routes.find((r) => r.isCurrent) ?? trip.data?.routes[0])?.id ?? "";
  const route = useRoute(routeId);
  const myRole = trip.data?.members.find((m) => m.id === me?.id)?.role;

  const [draft, setDraft] = useState("");
  const [refs, setRefs] = useState<ChatRef[]>([]);
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [sending, setSending] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [cursor, setCursor] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const messages = query.data?.messages ?? [];
  const lastId = messages.at(-1)?.id;
  // A streamed answer grows in place: follow it down.
  const lastText = messages.at(-1)?.text;

  // While the chat is on screen it's read: tell the API, and clear the badge.
  useEffect(() => {
    CHAT_OPEN.add(tripId);
    return () => {
      CHAT_OPEN.delete(tripId);
    };
  }, [tripId]);
  useEffect(() => {
    if (!ready || !lastId) return;
    qc.setQueryData<ChatUnread>(keys.chatUnread(tripId), (u) => (u ? { ...u, unread: 0 } : u));
    void api(`/trips/${tripId}/chat/read`, { method: "PUT" }).catch(() => undefined);
  }, [lastId, ready, tripId, qc]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [lastId, lastText]);

  const onMessage = useCallback(
    (m: ChatMessage) => qc.setQueryData<ChatPage>(keys.chat(tripId), (page) => (page ? { ...page, messages: mergeMessage(page.messages, m) } : page)),
    [qc, tripId],
  );

  const older = async () => {
    const first = messages[0];
    if (!first) return;
    setLoadingOlder(true);
    try {
      const page = await api<ChatPage>(`/trips/${tripId}/chat?before=${encodeURIComponent(first.id)}`);
      qc.setQueryData<ChatPage>(keys.chat(tripId), (old) =>
        old
          ? {
              ...old,
              hasMore: page.hasMore,
              messages: page.messages.reduce(mergeMessage, old.messages),
            }
          : old,
      );
    } catch (e) {
      setError(e);
    } finally {
      setLoadingOlder(false);
    }
  };

  // What @ and # can pick: members and Gadaboo, and the route's stops.
  const people: ChatPerson[] = query.data?.members.filter((m) => m.id !== me?.id) ?? [];
  const stops = useMemo(
    () =>
      (route.data?.stops ?? []).map((s) => ({
        kind: "stop" as const,
        id: s.id,
        label: s.city.name,
      })),
    [route.data],
  );
  const typed = trigger(draft, cursor);
  const options: { label: string; insert: string; ref?: ChatRef }[] =
    typed?.char === "@"
      ? [
          ...(query.data?.agent ? [{ label: "Gadaboo (the agent)", insert: "@gadaboo " }] : []),
          ...people.map((p) => ({ label: p.name, insert: `@${p.name} ` })),
        ].filter((o) => o.insert.toLowerCase().includes(typed.query))
      : typed?.char === "#"
        ? stops.filter((s) => s.label.toLowerCase().includes(typed.query)).map((s) => ({ label: s.label, insert: `${refText(s)} `, ref: s }))
        : [];
  const pick = (o: (typeof options)[number]) => {
    if (!typed) return;
    const next = draft.slice(0, typed.start) + o.insert + draft.slice(cursor);
    setDraft(next);
    if (o.ref) setRefs((r) => [...r, o.ref!]);
    const at = typed.start + o.insert.length;
    setCursor(at);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(at, at);
    });
  };

  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const room = CHAT_MAX_IMAGES - photos.length;
    const ready = await prepareUploads([...files].slice(0, room));
    setPhotos((p) => [...p, ...ready.map((file) => ({ file, url: URL.createObjectURL(file) }))]);
  };

  const send = async () => {
    const text = draft.trim();
    if ((!text && !photos.length) || sending) return;
    setSending(true);
    setError(null);
    try {
      const picked = refsInText(text, refs);
      let message: ChatMessage;
      if (photos.length) {
        const form = new FormData();
        form.set("text", text);
        form.set("refs", JSON.stringify(picked));
        for (const p of photos) form.append("photo", p.file, p.file.name);
        message = await upload<ChatMessage>(`/trips/${tripId}/chat`, form);
      } else {
        message = await api<ChatMessage>(`/trips/${tripId}/chat`, {
          method: "POST",
          body: { text, refs: picked },
        });
      }
      onMessage(message);
      for (const p of photos) URL.revokeObjectURL(p.url);
      setPhotos([]);
      setDraft("");
      setRefs([]);
    } catch (e) {
      setError(e);
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };

  // A voice message is written out into the box, to check and fix before sending.
  const heard = async (clip: Clip) => {
    setHearing(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("audio", clip.blob, clip.name);
      const { text } = await upload<ChatTranscript>(`/trips/${tripId}/chat/transcribe`, form);
      setDraft((d) => (d.trim() ? `${d.trim()} ${text}` : text));
      requestAnimationFrame(() => input.current?.focus());
    } catch (e) {
      setError(e);
    } finally {
      setHearing(false);
    }
  };

  return (
    <section className="flex h-full min-h-0 flex-col bg-card" aria-label="Trip chat" data-testid="chat-panel">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        <h1 className="flex-1 text-base">Chat</h1>
        {query.data?.agent ? <span className="hidden text-xs text-ink-soft sm:inline">Write @gadaboo to ask the agent here.</span> : null}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-lg text-ink-soft hover:bg-paper-2"
            aria-label="Close the chat"
          >
            <XIcon />
          </button>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3" aria-live="polite">
        {query.isLoading ? <Spinner label="Loading the chat" /> : null}
        {query.error ? <ErrorNote error={query.error} /> : null}
        {query.data?.hasMore ? (
          <div className="mb-3 text-center">
            <Button size="sm" variant="ghost" onClick={() => void older()} disabled={loadingOlder}>
              {loadingOlder ? "Loading…" : "Show earlier messages"}
            </Button>
          </div>
        ) : null}
        {query.data && !messages.length ? (
          <p className="mt-8 text-center text-sm text-ink-soft">No messages yet. Say hi, mention someone with @, or point at a stop with #.</p>
        ) : null}
        <ol className="space-y-3">
          {messages.map((m) => (
            <Bubble
              key={m.id}
              message={m}
              mine={m.kind === "member" && Boolean(m.author) && m.author?.id === me?.id}
              canDelete={myRole === "owner"}
              canApply={Boolean(query.data?.canApply)}
              tripId={tripId}
              onMessage={onMessage}
            />
          ))}
        </ol>
        <div ref={bottom} />
      </div>
      <div className="relative border-t border-line bg-card px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
        {options.length ? (
          <ul
            className="absolute bottom-full left-3 right-3 mb-1 max-h-48 overflow-y-auto rounded-lg border border-line bg-card shadow-lg"
            role="listbox"
            aria-label={typed?.char === "@" ? "Mention someone" : "Point at a stop"}
          >
            {options.slice(0, 8).map((o) => (
              <li key={o.insert}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-paper-2"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(o);
                  }}
                >
                  {typed?.char}
                  {o.label}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {photos.length ? (
          <div className="mb-2 flex gap-2" data-testid="chat-photos">
            {photos.map((p, i) => (
              <div key={p.url} className="relative">
                <img src={p.url} alt={`Photo ${i + 1} to send`} className="h-14 w-14 rounded-lg object-cover" />
                <button
                  type="button"
                  className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-ink text-white"
                  aria-label={`Remove photo ${i + 1}`}
                  onClick={() => {
                    URL.revokeObjectURL(p.url);
                    setPhotos((all) => all.filter((x) => x !== p));
                  }}
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {error ? (
          <div className="mb-2">
            <ErrorNote error={error} />
          </div>
        ) : null}
        <div className="flex items-end gap-2">
          {query.data?.photos ? (
            <>
              <input
                ref={photoInput}
                type="file"
                accept={PHOTO_ACCEPT}
                multiple
                className="hidden"
                data-testid="chat-photo-input"
                onChange={(e) => {
                  void addPhotos(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => photoInput.current?.click()}
                disabled={photos.length >= CHAT_MAX_IMAGES || sending}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-line bg-paper hover:border-ink-faint disabled:opacity-50"
                aria-label="Add photos"
                title={`Add up to ${CHAT_MAX_IMAGES} photos`}
              >
                <CameraIcon className="h-5 w-5" />
              </button>
            </>
          ) : null}
          <label htmlFor="chat-message" className="sr-only">
            Message
          </label>
          <textarea
            id="chat-message"
            ref={input}
            value={draft}
            maxLength={CHAT_MAX_TEXT}
            rows={1}
            placeholder={hearing ? "Writing out your voice message…" : "Message the group"}
            disabled={hearing}
            onChange={(e) => {
              setDraft(e.target.value);
              setCursor(e.target.selectionStart ?? e.target.value.length);
            }}
            onSelect={(e) => setCursor(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (options.length && typed) pick(options[0]!);
                else void send();
              }
            }}
            className="max-h-40 min-h-11 flex-1 resize-none rounded-lg border border-line bg-paper px-3 py-2.5 text-sm focus:border-ink-faint focus:outline-none"
            data-testid="chat-input"
          />
          {query.data?.agent && !draft.trim() && !photos.length ? (
            <VoiceButton onClip={(clip) => void heard(clip)} disabled={hearing || sending} label="Hold to record a message" />
          ) : null}
          <Button variant="primary" onClick={() => void send()} disabled={sending || hearing || (!draft.trim() && !photos.length)} data-testid="chat-send">
            {sending ? "Sending…" : "Send"}
          </Button>
        </div>
      </div>
    </section>
  );
}
