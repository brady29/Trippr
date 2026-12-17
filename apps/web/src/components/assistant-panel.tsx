"use client";

import {
  ASSISTANT_MAX_MESSAGE,
  ASSISTANT_PLACEHOLDER,
  ASSISTANT_SUGGESTIONS,
  assistantFocusIds,
  hasRefs,
  acceptAttribute,
  type ApiError as ApiErrorBody,
  type AssistantBookingOffer,
  type AssistantChangeCard,
  type AssistantEvent,
  type AssistantDiff,
  type AssistantSettings,
  type AssistantProposal,
  type AssistantProposalResult,
  type AssistantProposalStatus,
  type AssistantRefLabel,
  type AssistantThread,
  type AssistantTurn,
  type ChangeSetUndoResult,
  type ChatMessage,
  type InboxItem,
} from "@gadaboo/contracts";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { diffKind, EXPANDED_KEY, keysAfter, keysAfterChange, mapHref, nodeId, targetLink, threadKey, withChangeUndone, withProposal } from "@/lib/assistant";
import { routeHref } from "@/lib/routes";
import { api, API_URL, ApiError, authHeaders } from "@/lib/api";
import { useChatUnread } from "@/lib/chat";
import { useAuth } from "@/lib/auth";
import type { Clip } from "@/lib/audio-recorder";
import { prepareUploads } from "@/lib/image-resize";
import { questionForm } from "@/lib/voice";
import { CameraIcon, CollapseIcon, ExpandIcon, MicIcon, XIcon } from "./icons";
import { Button, ErrorNote, Spinner } from "./ui";
import { VoiceButton } from "./voice-button";

/**
 * The Gadaboo agent: a sidebar (or, expanded, the whole screen) where members
 * ask about the trip. Gemini reads the plan with read-only tools, searches the
 * web and Google Flights, and changes the plan for editors: small changes
 * straight away, each with an Undo, bigger ones as cards that show the plan
 * before and after and change nothing until the editor approves them.
 * Loaded on demand from the Gadaboo agent button, so none of this is in the
 * main bundle.
 */


const CHIP_STYLE: Record<AssistantRefLabel["kind"], string> = {
  stop: "border-board/30 bg-board/5",
  city: "border-board/30 bg-board/5",
  activity: "border-tag-food/50 bg-tag-food/10",
  leg: "border-sky/40 bg-sky/10",
  hotel: "border-ok/40 bg-ok/10",
};
const CHIP_KIND: Record<AssistantRefLabel["kind"], string> = { stop: "Stop", city: "City", activity: "Activity", leg: "Ticket", hotel: "Hotel" };

/** A recorded conversation shown to the demo account, which can't ask (it would spend real money). */
const DEMO_TURNS: AssistantTurn[] = [
  { role: "user", text: "Is there a train from Fukuoka to Nagasaki?", at: "" },
  {
    role: "assistant",
    text: "Yes. Trains from Hakata to Nagasaki run a few times an hour and take about 1.5 hours, with a quick change to the shinkansen at Takeo-Onsen. Fukuoka is already on the current route, so a night in Nagasaki would fit just after it.",
    at: "",
    tools: ["Looking for a way from FUK to NGS…", "Looking at the route…"],
    labels: [
      { kind: "city", id: "FUK", label: "Fukuoka" },
      { kind: "city", id: "NGS", label: "Nagasaki" },
    ],
    refs: { stopIds: [], activityIds: [], legIds: [], hotelIds: [], cityCodes: ["FUK", "NGS"] },
  },
  { role: "user", text: "Which days are free?", at: "" },
  {
    role: "assistant",
    text: "Most days after Osaka have nothing planned yet. Arrival days are taken up by travel, so the best open days for a day trip are the middle days of the longer stops, like Kyoto and Seoul.",
    at: "",
    tools: ["Checking the day-by-day plan…"],
    labels: [
      { kind: "city", id: "UKY", label: "Kyoto" },
      { kind: "city", id: "SEL", label: "Seoul" },
    ],
    refs: { stopIds: [], activityIds: [], legIds: [], hotelIds: [], cityCodes: ["UKY", "SEL"] },
  },
];

/** Photos the agent takes: one at a time, as JPEG after resizing (Safari turns HEIC into JPEG too). */
const PHOTO_ACCEPT = acceptAttribute(["jpeg", "png", "webp", "heic"]);

/**
 * Posts a question and reads the server-sent events until the answer is done. A photo or a voice clip goes as
 * multipart/form-data (the browser sets the boundary); a typed question as JSON.
 */
async function streamAnswer(tripId: string, body: string | FormData, signal: AbortSignal, onEvent: (event: AssistantEvent) => void) {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/trips/${tripId}/assistant`, {
      method: "POST",
      headers: { ...(await authHeaders()), ...(typeof body === "string" ? { "content-type": "application/json" } : {}) },
      body,
      signal,
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ApiError(0, "network", "I can't reach the server. Check your connection and try again.");
  }
  if (!res.ok || !res.body) {
    let body: ApiErrorBody | undefined;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      body = undefined;
    }
    throw new ApiError(res.status, body?.error.code ?? "internal", body?.error.message ?? `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (data) onEvent(JSON.parse(data) as AssistantEvent);
    }
  }
}

function ToolLines({ tools }: { tools: string[] }) {
  if (!tools.length) return null;
  return (
    <ul className="mb-1.5 space-y-0.5" aria-label="What the agent looked at">
      {tools.map((t, i) => (
        <li key={i} className="font-mono text-[11px] text-ink-faint">
          {t}
        </li>
      ))}
    </ul>
  );
}

const STATUS_LABEL: Record<AssistantProposalStatus, string> = {
  open: "Suggested",
  applied: "Applied",
  dismissed: "Dismissed",
  stale: "Out of date",
  failed: "Couldn't apply",
};
const STATUS_STYLE: Record<AssistantProposalStatus, string> = {
  open: "bg-mark/20 text-ink",
  applied: "bg-ok/15 text-ok",
  dismissed: "bg-paper-2 text-ink-faint",
  stale: "bg-stamp/10 text-stamp",
  failed: "bg-err/10 text-err",
};

const DIFF_ROW: Record<ReturnType<typeof diffKind>, { mark: string; style: string; label: string }> = {
  same: { mark: " ", style: "text-ink-faint", label: "unchanged" },
  added: { mark: "+", style: "bg-ok/10 text-ok", label: "added" },
  removed: { mark: "−", style: "bg-err/10 text-err line-through", label: "removed" },
  changed: { mark: "~", style: "bg-mark/15 text-ink", label: "changed" },
};

/**
 * What a suggestion changes, as the part of the plan it touches looks now and
 * after Apply. Stacked in the sidebar (each changed line shows its old text
 * struck through above the new); side by side when the panel is full screen.
 */
function DiffView({ diff, split }: { diff: AssistantDiff; split: boolean }) {
  if (split) {
    return (
      <div className="mt-2 overflow-hidden rounded-lg border border-line text-xs" data-testid="assistant-diff" data-layout="split">
        <div className="border-b border-line bg-paper-2 px-2.5 py-1 font-medium text-ink-soft">{diff.title}</div>
        <div className="grid grid-cols-2 divide-x divide-line">
          <div className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-wide text-ink-faint">Before</div>
          <div className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-wide text-ink-faint">After</div>
          {diff.rows.map((row, i) => {
            const kind = diffKind(row);
            return (
              <div key={i} className="contents">
                <div className={`border-t border-line px-2.5 py-1 ${kind === "same" ? "text-ink-faint" : kind === "added" ? "" : "bg-err/10 text-err"}`}>
                  {row.before ?? <span className="sr-only">nothing</span>}
                </div>
                <div className={`border-t border-line px-2.5 py-1 ${kind === "same" ? "text-ink-faint" : kind === "removed" ? "" : "bg-ok/10 text-ok"}`}>
                  {row.after ?? <span className="sr-only">removed</span>}
                </div>
              </div>
            );
          })}
        </div>
        {diff.more ? <div className="border-t border-line px-2.5 py-1 text-ink-faint">{diff.more}</div> : null}
      </div>
    );
  }
  return (
    <div className="mt-2 overflow-hidden rounded-lg border border-line text-xs" data-testid="assistant-diff" data-layout="stacked">
      <div className="flex items-center justify-between border-b border-line bg-paper-2 px-2.5 py-1">
        <span className="font-medium text-ink-soft">{diff.title}</span>
        <span className="font-mono text-[10px] uppercase tracking-wide text-ink-faint">Before → after</span>
      </div>
      <ul>
        {diff.rows.flatMap((row, i) => {
          const kind = diffKind(row);
          const line = (key: string, k: typeof kind, text: string) => (
            <li key={key} className={`flex gap-2 px-2.5 py-0.5 ${DIFF_ROW[k].style}`}>
              <span aria-hidden className="w-2 shrink-0 font-mono">
                {DIFF_ROW[k].mark}
              </span>
              <span className="sr-only">{DIFF_ROW[k].label}: </span>
              <span className="min-w-0">{text}</span>
            </li>
          );
          if (kind === "changed") return [line(`${i}-b`, "removed", row.before!), line(`${i}-a`, "added", row.after!)];
          return [line(String(i), kind, (row.after ?? row.before)!)];
        })}
      </ul>
      {diff.more ? <div className="border-t border-line px-2.5 py-1 text-ink-faint">{diff.more}</div> : null}
    </div>
  );
}

/** Refreshes what a suggestion changed; live updates skip your own changes, so the panel does it. */
function invalidateAfter(qc: QueryClient, tripId: string, proposal: AssistantProposal) {
  for (const queryKey of keysAfter(tripId, proposal)) void qc.invalidateQueries({ queryKey });
}

/** One suggested change: what it does, Apply and Dismiss, and what happened. Editors and owners only. */
function ProposalCard({ proposal, tripId, onNavigate, split }: { proposal: AssistantProposal; tripId: string; onNavigate: () => void; split: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"apply" | "dismiss" | null>(null);
  const [error, setError] = useState<unknown>(null);
  // Open suggestions always show the change, so it is seen before it is approved; done ones only on request,
  // also when a card on screen goes stale, as its view no longer matches the plan.
  const [showDiff, setShowDiff] = useState(false);

  const store = (next: AssistantProposal) => qc.setQueryData<AssistantThread>(threadKey(tripId), (old) => withProposal(old, next));

  const act = async (action: "apply" | "dismiss") => {
    setBusy(action);
    setError(null);
    try {
      const res = await api<AssistantProposalResult>(`/trips/${tripId}/assistant/proposals/${encodeURIComponent(proposal.id)}/${action}`, { method: "POST" });
      store(res.proposal);
      if (action === "apply" && res.proposal.status === "applied") {
        invalidateAfter(qc, tripId, res.proposal);
        // Other open suggestions on that route, or ideas for that city, now show the plan as it is after this one.
        void qc.invalidateQueries({ queryKey: threadKey(tripId) });
      }
    } catch (e) {
      const stale = (e instanceof ApiError && e.code === "version_conflict" ? (e.details as { proposal?: AssistantProposal } | undefined)?.proposal : undefined) ?? null;
      if (stale) store(stale);
      else setError(e);
      void qc.invalidateQueries({ queryKey: threadKey(tripId) });
    } finally {
      setBusy(null);
    }
  };

  const link = proposal.status === "applied" && proposal.target ? targetLink(tripId, proposal.target) : null;
  const done = proposal.status !== "open";
  // The plan changed since (stale) or the change couldn't be made (failed): the view is only what was suggested.
  const outdated = proposal.status === "stale" || proposal.status === "failed";
  return (
    <li
      className={`rounded-xl border px-3 py-2.5 ${done ? "border-line bg-paper" : "border-mark/60 bg-mark/5"}`}
      data-testid="assistant-proposal"
      data-status={proposal.status}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className={`font-medium leading-snug ${proposal.status === "dismissed" ? "text-ink-faint line-through" : ""}`}>{proposal.summary}</div>
          {proposal.detail ? <div className="mt-0.5 text-xs text-ink-soft">{proposal.detail}</div> : null}
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${STATUS_STYLE[proposal.status]}`}>
          {STATUS_LABEL[proposal.status]}
        </span>
      </div>
      {proposal.diff ? (
        proposal.status === "open" || showDiff ? (
          <>
            {outdated ? (
              <p className="mt-1.5 text-xs text-ink-faint">
                {proposal.status === "stale" ? "As suggested. The plan has changed since, so this may not match it." : "As suggested. It wasn't applied."}
              </p>
            ) : null}
            <DiffView diff={proposal.diff} split={split} />
            {proposal.status !== "open" ? (
              <button onClick={() => setShowDiff(false)} className="mt-1 text-xs text-ink-faint underline-offset-2 hover:underline">
                Hide before and after
              </button>
            ) : null}
          </>
        ) : (
          <button onClick={() => setShowDiff(true)} className="mt-1 text-xs text-ink-faint underline-offset-2 hover:underline">
            {outdated ? "Show before and after as suggested" : "Show before and after"}
          </button>
        )
      ) : null}
      {proposal.note && proposal.status !== "open" ? (
        <p className={`mt-1 text-xs ${proposal.status === "applied" ? "text-ink-soft" : proposal.status === "dismissed" ? "text-ink-faint" : "text-err"}`}>{proposal.note}</p>
      ) : null}
      {proposal.status === "open" ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="primary" onClick={() => void act("apply")} disabled={busy !== null}>
            {busy === "apply" ? "Applying…" : "Approve and apply"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void act("dismiss")} disabled={busy !== null}>
            Dismiss
          </Button>
        </div>
      ) : null}
      {link ? (
        <Link href={link.href} onClick={onNavigate} className="mt-1.5 inline-block text-xs font-medium text-sky underline-offset-2 hover:underline">
          {link.label}
        </Link>
      ) : null}
      {error ? (
        <div className="mt-1.5">
          <ErrorNote error={error} />
        </div>
      ) : null}
    </li>
  );
}

/** A change the agent made: what changed, the before and after on request, and Undo. Editors and owners only. */
function ChangeCard({ change, tripId, actorName, onNavigate, split }: { change: AssistantChangeCard; tripId: string; actorName: string; onNavigate: () => void; split: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showDiff, setShowDiff] = useState(false);
  const undone = change.status === "undone";

  const undo = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<ChangeSetUndoResult>(`/changesets/${encodeURIComponent(change.changeSetId)}/undo`, { method: "POST" });
      qc.setQueryData<AssistantThread>(threadKey(tripId), (old) => withChangeUndone(old, change.changeSetId, res.changeSet.undoneAt ?? new Date().toISOString()));
      for (const queryKey of keysAfterChange(tripId)) void qc.invalidateQueries({ queryKey });
    } catch (e) {
      setError(e);
      void qc.invalidateQueries({ queryKey: threadKey(tripId) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="rounded-xl border border-ok/40 bg-ok/5 px-3 py-2.5" data-testid="assistant-change" data-status={change.status}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className={`font-medium leading-snug ${undone ? "text-ink-faint line-through" : ""}`}>{change.summary}</div>
          <div className="mt-0.5 text-xs text-ink-soft">
            Changed by Gadaboo for {actorName}
            {change.via === "voice" ? " from a voice message. If it heard you wrong, Undo puts it back." : ""}
          </div>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${undone ? "bg-board-3 text-ink-faint" : "bg-ok/15 text-ok"}`}>
          {undone ? "Undone" : "Changed"}
        </span>
      </div>
      {change.lines.length > 1 ? (
        <ul className="mt-1 list-disc pl-4 text-xs text-ink-soft">
          {change.lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      ) : null}
      {change.diffs.length ? (
        showDiff ? (
          <>
            {change.diffs.map((d, i) => (
              <DiffView key={i} diff={d} split={split} />
            ))}
            <button onClick={() => setShowDiff(false)} className="mt-1 text-xs text-ink-faint underline-offset-2 hover:underline">
              Hide before and after
            </button>
          </>
        ) : (
          <button onClick={() => setShowDiff(true)} className="mt-1 text-xs text-ink-faint underline-offset-2 hover:underline">
            Show before and after
          </button>
        )
      ) : null}
      {change.note ? <p className="mt-1 text-xs text-ink-soft">{change.note}</p> : null}
      <div className="mt-2 flex items-center gap-3">
        {!undone ? (
          <Button size="sm" variant="ghost" onClick={() => void undo()} disabled={busy} data-testid="assistant-undo">
            {busy ? "Undoing…" : "Undo"}
          </Button>
        ) : null}
        {change.routeId ? (
          <Link href={routeHref(tripId, change.routeId)} onClick={onNavigate} className="text-xs font-medium text-sky underline-offset-2 hover:underline">
            Open the route
          </Link>
        ) : null}
      </div>
      {error ? (
        <div className="mt-1.5">
          <ErrorNote error={error} />
        </div>
      ) : null}
    </li>
  );
}

/** A booking read from a photo, offered rather than added: Save as booking or Not now. Editors and owners only. */
function BookingOfferCard({ offer, tripId }: { offer: AssistantBookingOffer; tripId: string }) {
  const qc = useQueryClient();
  const [state, setState] = useState(offer);
  const [busy, setBusy] = useState<"save" | "dismiss" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const act = async (action: "save" | "dismiss") => {
    setBusy(action);
    setError(null);
    try {
      const item = await api<InboxItem>(`/inbox/${encodeURIComponent(offer.inboxItemId)}/${action === "save" ? "accept" : "dismiss"}`, { method: "POST" });
      setState((s) => ({ ...s, status: item.status === "applied" ? "saved" : item.status === "dismissed" ? "dismissed" : item.status === "failed" ? "failed" : "open", note: item.note }));
      for (const queryKey of keysAfterChange(tripId)) void qc.invalidateQueries({ queryKey });
      void qc.invalidateQueries({ queryKey: ["inbox", tripId] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <li className="rounded-xl border border-sky/40 bg-sky/5 px-3 py-2.5" data-testid="assistant-booking" data-status={state.status}>
      <div className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">{state.kind === "leg" ? "Ticket in your photo" : "Hotel booking in your photo"}</div>
      <div className="font-medium leading-snug">{state.summary}</div>
      {state.note ? <p className="mt-0.5 text-xs text-ink-soft">{state.note}</p> : null}
      {state.status === "open" ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="primary" onClick={() => void act("save")} disabled={busy !== null}>
            {busy === "save" ? "Saving…" : "Save as booking"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void act("dismiss")} disabled={busy !== null}>
            Not now
          </Button>
        </div>
      ) : (
        <p className="mt-1 text-xs text-ink-soft">{state.status === "saved" ? "Saved to the trip." : state.status === "dismissed" ? "Not saved." : "Couldn't save it. It's in the Inbox."}</p>
      )}
      {error ? <ErrorNote error={error} /> : null}
    </li>
  );
}

/** A viewer's suggestions for the editors, and "Ask the editors in chat", which posts them there as a card. */
function SuggestionsForEditors({ turn, tripId, onNavigate, chat }: { turn: AssistantTurn; tripId: string; onNavigate: () => void; chat: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const suggestions = turn.suggestions ?? [];
  if (!suggestions.length) return null;
  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      const message = await api<ChatMessage>(`/trips/${tripId}/chat/suggestions`, { method: "POST", body: { proposalIds: suggestions.map((p) => p.id) } });
      qc.setQueryData<AssistantThread>(threadKey(tripId), (old) =>
        old ? { ...old, turns: old.turns.map((t) => (t.suggestions?.some((p) => p.id === suggestions[0]!.id) ? { ...t, suggestionsPosted: message.id } : t)) } : old,
      );
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2.5 rounded-xl border border-line bg-paper px-3 py-2.5" data-testid="assistant-suggestions">
      <div className="text-xs font-medium text-ink-soft">For an editor to apply</div>
      <ul className="mt-1 list-disc pl-4 text-sm">
        {suggestions.map((p) => (
          <li key={p.id}>{p.summary}</li>
        ))}
      </ul>
      {turn.suggestionsPosted ? (
        <Link href={`/trips/${tripId}/chat`} onClick={onNavigate} className="mt-1.5 inline-block text-xs font-medium text-sky underline-offset-2 hover:underline">
          Posted in chat. Open the chat
        </Link>
      ) : chat ? (
        <Button size="sm" className="mt-2" onClick={() => void post()} disabled={busy} data-testid="ask-editors">
          {busy ? "Posting…" : "Ask the editors in chat"}
        </Button>
      ) : null}
      {error ? <ErrorNote error={error} /> : null}
    </div>
  );
}

function Answer({
  turn,
  tripId,
  onNavigate,
  canPropose = false,
  split = false,
  actorName = "you",
  chat = false,
}: {
  turn: AssistantTurn;
  tripId: string;
  onNavigate: () => void;
  canPropose?: boolean;
  split?: boolean;
  actorName?: string;
  chat?: boolean;
}) {
  const labels = turn.labels ?? [];
  const bookings = canPropose ? (turn.bookings ?? []) : [];
  const proposals = canPropose ? (turn.proposals ?? []) : [];
  const changes = canPropose ? (turn.changes ?? []) : [];
  return (
    <div className="rounded-2xl rounded-tl-sm border border-line bg-card px-3.5 py-3 text-sm" data-testid="assistant-answer">
      <ToolLines tools={turn.tools ?? []} />
      {turn.text ? <div className="whitespace-pre-wrap leading-relaxed">{turn.text}</div> : null}
      {turn.error ? <p className="mt-1 text-xs text-err">{turn.error}</p> : null}
      {changes.length ? (
        <ul className="mt-2.5 space-y-2" aria-label="Changes made">
          {changes.map((c) => (
            <ChangeCard key={c.changeSetId} change={c} tripId={tripId} actorName={actorName} onNavigate={onNavigate} split={split} />
          ))}
        </ul>
      ) : null}
      {proposals.length ? (
        <ul className="mt-2.5 space-y-2" aria-label="Suggested changes">
          {proposals.map((p) => (
            <ProposalCard key={p.id} proposal={p} tripId={tripId} onNavigate={onNavigate} split={split} />
          ))}
        </ul>
      ) : null}
      {bookings.length ? (
        <ul className="mt-2.5 space-y-2" aria-label="Bookings in your photo">
          {bookings.map((b) => (
            <BookingOfferCard key={b.inboxItemId} offer={b} tripId={tripId} />
          ))}
        </ul>
      ) : null}
      {!canPropose ? <SuggestionsForEditors turn={turn} tripId={tripId} onNavigate={onNavigate} chat={chat} /> : null}
      {labels.length ? (
        <div className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Things this answer is about">
          {labels.map((l) => (
            <Link
              key={`${l.kind}:${l.id}`}
              href={mapHref(tripId, [nodeId(l)])}
              onClick={onNavigate}
              className={`inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-xs hover:border-ink-faint ${CHIP_STYLE[l.kind]}`}
              title={`${CHIP_KIND[l.kind]}: show on the map`}
            >
              <span className="text-[10px] uppercase tracking-wide text-ink-faint">{CHIP_KIND[l.kind]}</span>
              <span className="truncate">{l.label}</span>
            </Link>
          ))}
        </div>
      ) : null}
      {turn.citations?.length ? (
        <ol className="mt-2.5 space-y-1 border-t border-line pt-2 text-xs" aria-label="Sources">
          {turn.citations.map((c, i) => (
            <li key={c.url} className="truncate">
              <span className="mr-1 font-mono text-ink-faint">[{i + 1}]</span>
              <a href={c.url} target="_blank" rel="noopener noreferrer" className="text-sky underline-offset-2 hover:underline">
                {c.title || new URL(c.url).hostname}
              </a>
            </li>
          ))}
        </ol>
      ) : null}
      {hasRefs(turn.refs) ? (
        <Link
          href={mapHref(tripId, assistantFocusIds(turn.refs))}
          onClick={onNavigate}
          className="mt-2.5 inline-flex h-8 items-center rounded-lg border border-line bg-paper px-2.5 text-xs font-medium hover:border-ink-faint"
        >
          Show on map
        </Link>
      ) : null}
    </div>
  );
}

/** "Ask me first": every change comes back as a card to approve. The member's own setting. */
function AskFirstToggle({ tripId, askFirst }: { tripId: string; askFirst: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<AssistantSettings>(`/trips/${tripId}/assistant/settings`, { method: "PUT", body: { askFirst: !askFirst } });
      qc.setQueryData<AssistantThread>(threadKey(tripId), (old) => (old ? { ...old, askFirst: res.askFirst, directChanges: res.directChanges } : old));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1.5">
      <label className="inline-flex min-h-[2.75rem] cursor-pointer items-center gap-2 text-xs text-amber-soft/80">
        <input type="checkbox" checked={askFirst} onChange={() => void toggle()} disabled={busy} className="h-4 w-4" data-testid="assistant-ask-first" />
        Ask me first before every change
      </label>
      {error ? <ErrorNote error={error} /> : null}
    </div>
  );
}

/**
 * The member's own message. A voice message shows what Gadaboo heard; tapping it puts the words in the box to fix
 * and send again.
 */
function Question({ text, input, onEdit, photo }: { text: string; input?: AssistantTurn["input"]; onEdit?: (text: string) => void; photo?: string | null }) {
  const body = (
    <>
      {photo ? <img src={photo} alt="Your photo" className="mb-1.5 max-h-40 rounded-lg object-cover" /> : null}
      {input === "voice" || input === "photo" ? (
        <span className="mb-0.5 flex items-center gap-1 text-[10px] uppercase tracking-wide text-amber-soft/70">
          {input === "voice" ? <MicIcon className="h-3 w-3" /> : <CameraIcon className="h-3 w-3" />}
          {input === "voice" ? (onEdit ? "Heard. Tap to edit" : "Heard") : "With a photo"}
        </span>
      ) : null}
      {text}
    </>
  );
  const style = "ml-auto block max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-board px-3.5 py-2.5 text-left text-sm text-amber-soft";
  if (input === "voice" && onEdit) {
    return (
      <button type="button" className={`${style} hover:bg-board-3`} onClick={() => onEdit(text)} data-testid="assistant-transcript" title="Edit and send again">
        {body}
      </button>
    );
  }
  return <div className={style}>{body}</div>;
}

function Conversation({
  turns,
  tripId,
  onNavigate,
  canPropose = false,
  split = false,
  actorName,
  onEdit,
  chat = false,
}: {
  turns: AssistantTurn[];
  tripId: string;
  onNavigate: () => void;
  canPropose?: boolean;
  split?: boolean;
  actorName?: string;
  onEdit?: (text: string) => void;
  chat?: boolean;
}) {
  return (
    <>
      {turns.map((t, i) =>
        t.role === "user" ? (
          <Question key={i} text={t.text} input={t.input} onEdit={onEdit} />
        ) : (
          <Answer key={i} turn={t} tripId={tripId} onNavigate={onNavigate} canPropose={canPropose} split={split} actorName={actorName} chat={chat} />
        ),
      )}
    </>
  );
}

interface Pending {
  question: string;
  text: string;
  tools: string[];
  input?: AssistantTurn["input"];
  /** A voice message whose words haven't come back yet. */
  listening?: boolean;
  /** The photo sent, shown in the bubble while the answer streams. */
  photo?: string | null;
}

/** Wide enough for the expand button (Tailwind's sm) and for Before and After side by side. */
const WIDE = "(min-width: 640px)";

function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return wide;
}

/** `initialDraft` fills the question box when the panel opens (Today's "Ask Gadaboo"); nothing is sent until the member sends it. */
export default function AssistantPanel({ tripId, onClose, initialDraft }: { tripId: string; onClose: () => void; initialDraft?: string }) {
  const auth = useAuth();
  const ready = auth.status === "signedIn";
  const myName = auth.me?.name ?? "you";
  const qc = useQueryClient();
  const thread = useQuery({
    queryKey: threadKey(tripId),
    queryFn: () => api<AssistantThread>(`/trips/${tripId}/assistant`),
    enabled: ready,
  });
  const [draft, setDraft] = useState(initialDraft ?? "");
  const [pending, setPending] = useState<Pending | null>(null);
  // A photo waiting to go with the next question (resized), and its preview.
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const chatOn = Boolean(useChatUnread(tripId).data?.enabled);
  const [error, setError] = useState<unknown>(null);
  const [clearing, setClearing] = useState(false);
  // Sidebar by default; full screen when asked, remembered for next time.
  const [expanded, setExpanded] = useState(() => {
    try {
      return window.localStorage.getItem(EXPANDED_KEY) === "1";
    } catch {
      return false;
    }
  });
  // On a narrow window the panel is the whole screen anyway and has no expand button: keep the stacked view there.
  const wide = useWide();
  const split = expanded && wide;
  const toggleExpanded = () =>
    setExpanded((was) => {
      try {
        window.localStorage.setItem(EXPANDED_KEY, was ? "0" : "1");
      } catch {
        // Private mode: just don't remember.
      }
      return !was;
    });
  const abort = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    panel.current?.focus();
    // Closing the panel stops an answer that is still streaming.
    return () => abort.current?.abort();
  }, []);

  const turns = thread.data?.turns ?? [];
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [turns.length, pending?.text, pending?.tools.length]);

  const ask = useCallback(
    async (message: string, clip?: Clip | null) => {
      const question = message.trim();
      const attached = clip ? null : photo;
      if ((!question && !clip) || pending) return;
      setError(null);
      setDraft("");
      setPhoto(null);
      const how: AssistantTurn["input"] = clip ? "voice" : attached ? "photo" : undefined;
      setPending({ question: clip ? "" : question, text: "", tools: [], input: how, listening: Boolean(clip), photo: attached?.url ?? null });
      const controller = new AbortController();
      abort.current = controller;
      // A voice message stands for what was heard.
      let asked = question;
      let ok = false;
      try {
        const body = clip || attached ? questionForm(question, { photo: attached?.file, clip }) : JSON.stringify({ message: question });
        await streamAnswer(tripId, body, controller.signal, (event) => {
          if (event.type === "transcript") {
            asked = event.text;
            setPending((p) => (p ? { ...p, question: event.text, listening: false } : p));
          } else if (event.type === "text") setPending((p) => (p ? { ...p, text: p.text + event.text } : p));
          else if (event.type === "tool") setPending((p) => (p ? { ...p, tools: [...p.tools, event.label] } : p));
          else if (event.type === "error") setError(new Error(event.message));
          else if (event.type === "done") {
            ok = true;
            // Live updates skip your own changes: refresh what the agent changed.
            if (event.turn.changes?.length) for (const queryKey of keysAfterChange(tripId)) if (queryKey[0] !== "assistant") void qc.invalidateQueries({ queryKey });
            qc.setQueryData<AssistantThread>(threadKey(tripId), (old) =>
              old
                ? {
                    ...old,
                    usedToday: event.usedToday,
                    turns: [...old.turns, { role: "user", text: asked, at: event.turn.at, ...(how ? { input: how } : {}) }, event.turn],
                  }
                : old,
            );
          }
        });
      } catch (e) {
        if (!controller.signal.aborted) {
          setError(e);
          setDraft(question);
          if (attached) setPhoto(attached);
        }
        // A stopped or failed answer may still have been saved; show what the server kept.
        void qc.invalidateQueries({ queryKey: threadKey(tripId) });
      } finally {
        abort.current = null;
        setPending(null);
        if (ok && attached) URL.revokeObjectURL(attached.url);
        input.current?.focus();
      }
    },
    [pending, photo, qc, tripId],
  );

  const pickPhoto = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const [ready] = await prepareUploads([file]);
    if (!ready) return;
    setPhoto((old) => {
      if (old) URL.revokeObjectURL(old.url);
      return { file: ready, url: URL.createObjectURL(ready) };
    });
    input.current?.focus();
  };

  // Fix a misheard voice message: its words go in the box to edit and send again.
  const editHeard = useCallback((text: string) => {
    setDraft(text);
    requestAnimationFrame(() => input.current?.focus());
  }, []);

  const clear = async () => {
    setClearing(true);
    setError(null);
    try {
      await api(`/trips/${tripId}/assistant`, { method: "DELETE" });
      qc.setQueryData<AssistantThread>(threadKey(tripId), (old) => (old ? { ...old, turns: [] } : old));
    } catch (e) {
      setError(e);
    } finally {
      setClearing(false);
    }
  };

  const data = thread.data;
  const canAsk = Boolean(data?.enabled);
  const left = data ? Math.max(data.dailyLimit - data.usedToday, 0) : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Gadaboo agent">
      <button className="stage-backdrop absolute inset-0 hidden bg-board/40 sm:block" aria-label="Close the Gadaboo agent" onClick={onClose} />
      <div
        ref={panel}
        tabIndex={-1}
        className={`stage-drawer relative flex h-[100dvh] w-full flex-col bg-paper shadow-2xl transition-[max-width] duration-200 focus:outline-none ${expanded ? "sm:max-w-none" : "sm:max-w-md"}`}
        data-testid="assistant-panel"
        data-expanded={expanded}
      >
        <div className="bg-board px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-amber-soft">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-mono text-[11px] uppercase tracking-[0.25em] text-amber-soft/70">Ask, plan, change</div>
              <h2 className="mt-1 text-xl font-semibold text-amber">Gadaboo agent</h2>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {canAsk && turns.length ? (
                <button
                  onClick={() => void clear()}
                  disabled={clearing || Boolean(pending)}
                  className="rounded px-2 py-1 text-xs text-amber-soft/80 hover:bg-board-3 hover:text-amber disabled:opacity-50"
                >
                  Clear
                </button>
              ) : null}
              <button
                onClick={toggleExpanded}
                className="hidden h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-board-3 sm:grid"
                aria-label={expanded ? "Back to the sidebar" : "Expand to full screen"}
                aria-pressed={expanded}
                title={expanded ? "Back to the sidebar" : "Expand to full screen"}
                data-testid="assistant-expand"
              >
                {expanded ? <CollapseIcon /> : <ExpandIcon />}
              </button>
              <button onClick={onClose} className="-m-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-board-3" aria-label="Close">
                <XIcon />
              </button>
            </div>
          </div>
          <p className="mt-1.5 text-xs text-amber-soft/70">
            I answer from your trip plan, and search the web and Google Flights when the plan doesn&apos;t say.{" "}
            {data?.canPropose
              ? data.directChanges
                ? "Tell me what to change and I'll do it, with an Undo. I ask first before bigger changes."
                : "I suggest changes with a before and after view, and change nothing until you approve."
              : "I can read the plan but not change it."}
          </p>
          {data?.canPropose ? <AskFirstToggle tripId={tripId} askFirst={Boolean(data.askFirst)} /> : null}
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4" aria-live="polite">
          <div className={`space-y-3 ${expanded ? "mx-auto max-w-4xl" : ""}`}>
          {thread.isPending ? <Spinner /> : null}
          {thread.error ? <ErrorNote error={thread.error} /> : null}

          {data?.reason === "demo" ? (
            <>
              <div className="rounded-xl border border-line bg-card px-3.5 py-3 text-sm" data-testid="assistant-off">
                I&apos;m switched off for the demo account, so public visitors don&apos;t run up a bill. Here&apos;s a recorded example of how I help.
              </div>
              <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-faint">Example conversation</div>
              <Conversation turns={DEMO_TURNS} tripId={tripId} onNavigate={onClose} />
            </>
          ) : null}

          {data?.reason === "off" ? (
            <div className="rounded-xl border border-line bg-card px-3.5 py-3 text-sm" data-testid="assistant-off">
              I&apos;m not switched on here, but everything else in Gadaboo works as usual.
            </div>
          ) : null}

          {canAsk ? (
            <>
              {turns.length === 0 && !pending ? (
                <div className="space-y-2">
                  <p className="text-sm text-ink-soft">Ask me anything about this trip, or start with one of these.</p>
                  <div className="flex flex-col items-start gap-1.5">
                    {ASSISTANT_SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        onClick={() => void ask(s)}
                        disabled={left === 0}
                        className="rounded-full border border-line bg-card px-3 py-1.5 text-left text-sm hover:border-ink-faint disabled:opacity-50"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <Conversation
                turns={turns}
                tripId={tripId}
                onNavigate={onClose}
                canPropose={Boolean(data?.canPropose)}
                split={split}
                actorName={myName}
                onEdit={pending ? undefined : editHeard}
                chat={chatOn}
              />
              {pending ? (
                <>
                  {pending.listening ? (
                    <div className="ml-auto w-fit rounded-2xl rounded-tr-sm bg-board px-3.5 py-2.5 text-sm text-amber-soft">
                      <Spinner label="Listening to your voice message" />
                    </div>
                  ) : (
                    <Question text={pending.question} input={pending.input} photo={pending.photo} />
                  )}
                  <div className="rounded-2xl rounded-tl-sm border border-line bg-card px-3.5 py-3 text-sm">
                    <ToolLines tools={pending.tools} />
                    {pending.text ? (
                      <div className="whitespace-pre-wrap leading-relaxed">{pending.text}</div>
                    ) : (
                      <Spinner label={pending.tools.length ? "Thinking it through" : "Reading your trip"} />
                    )}
                  </div>
                </>
              ) : null}
            </>
          ) : null}
          {error ? <ErrorNote error={error} /> : null}
          <div ref={bottom} />
          </div>
        </div>

        {canAsk ? (
          <form
            className="border-t border-line bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(draft);
            }}
          >
            {photo ? (
              <div className={`mb-2 flex items-center gap-2 ${expanded ? "mx-auto max-w-4xl" : ""}`} data-testid="assistant-photo">
                <img src={photo.url} alt="Photo to send" className="h-14 w-14 rounded-lg object-cover" />
                <span className="text-xs text-ink-soft">Goes with your question.</span>
                <button
                  type="button"
                  onClick={() => {
                    URL.revokeObjectURL(photo.url);
                    setPhoto(null);
                  }}
                  className="ml-auto grid h-9 w-9 place-items-center rounded-lg text-ink-soft hover:text-err"
                  aria-label="Remove the photo"
                >
                  <XIcon />
                </button>
              </div>
            ) : null}
            <div className={`flex items-end gap-2 ${expanded ? "mx-auto max-w-4xl" : ""}`}>
              <input
                ref={photoInput}
                type="file"
                accept={PHOTO_ACCEPT}
                className="hidden"
                data-testid="assistant-photo-input"
                onChange={(e) => {
                  void pickPhoto(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => photoInput.current?.click()}
                disabled={Boolean(pending) || left === 0}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-line bg-paper hover:border-ink-faint disabled:opacity-50"
                aria-label="Add a photo"
                title="Add a photo: a screenshot, a sign, a booking"
              >
                <CameraIcon className="h-5 w-5" />
              </button>
              <label htmlFor="assistant-question" className="sr-only">
                Your question
              </label>
              <textarea
                id="assistant-question"
                ref={input}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void ask(draft);
                  }
                }}
                rows={2}
                maxLength={ASSISTANT_MAX_MESSAGE}
                placeholder={photo ? "Ask about the photo" : data?.canPropose ? ASSISTANT_PLACEHOLDER : "Ask me about your trip…"}
                disabled={Boolean(pending) || left === 0}
                className="min-h-[2.75rem] flex-1 resize-none rounded-lg border border-line bg-paper px-3 py-2 text-base sm:text-sm"
              />
              {!pending && !draft.trim() && !photo ? <VoiceButton onClip={(clip) => void ask("", clip)} disabled={left === 0} /> : null}
              {pending ? (
                <Button onClick={() => abort.current?.abort()}>Stop</Button>
              ) : (
                <Button type="submit" variant="primary" disabled={!draft.trim() || left === 0}>
                  Ask
                </Button>
              )}
            </div>
            {data ? (
              <p className={`mt-1.5 text-[11px] text-ink-faint ${expanded ? "mx-auto max-w-4xl" : ""}`}>
                {left === 0 ? "That's all the questions I can answer today. Ask me again tomorrow." : `${left} of ${data.dailyLimit} questions left today.`}
              </p>
            ) : null}
          </form>
        ) : null}
      </div>
    </div>
  );
}
