"use client";

import { changedByLine, type ChangeSetList, type ChangeSetUndoResult, type ChangeSetView } from "@gadaboo/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { changeSetsKey, changeToastText, keysAfterChange, undoneLine } from "@/lib/assistant";
import { api } from "@/lib/api";
import { useDialogFocus } from "@/lib/focus";
import { CHANGESET_EVENT, type ChangeSetEvent } from "@/lib/live";
import { XIcon } from "./icons";
import { useSwipeToClose } from "./motion";
import { Button, ErrorNote, Spinner } from "./ui";

/** The trip's recent changes by Gadaboo, newest first. Every member can see them; editors can undo. */
export function useChangeSets(tripId: string, enabled = true) {
  return useQuery({
    queryKey: changeSetsKey(tripId),
    queryFn: () => api<ChangeSetList>(`/trips/${tripId}/changesets?limit=20`),
    enabled,
  });
}

/** Undo one change set, then refresh what it touched (live updates skip your own changes). */
function useUndo(tripId: string) {
  const qc = useQueryClient();
  return async (id: string) => {
    const res = await api<ChangeSetUndoResult>(`/changesets/${encodeURIComponent(id)}/undo`, { method: "POST" });
    for (const queryKey of keysAfterChange(tripId)) void qc.invalidateQueries({ queryKey });
    return res;
  };
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

function HistoryItem({ cs, tripId }: { cs: ChangeSetView; tripId: string }) {
  const undo = useUndo(tripId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const undone = undoneLine(cs);
  return (
    <li className="rounded-xl border border-line bg-card px-3 py-2.5 text-sm" data-testid="change-history-item">
      <div className={`font-medium leading-snug ${cs.undoneAt ? "text-ink-faint line-through" : ""}`}>{cs.summary}</div>
      <div className="mt-0.5 text-xs text-ink-soft">
        {changedByLine(cs)}
        {cs.routeName ? ` · ${cs.routeName}` : ""} · {when(cs.createdAt)}
      </div>
      {undone ? <div className="mt-0.5 text-xs text-ink-faint">{undone}</div> : null}
      {!cs.undoneAt && cs.blocked ? <div className="mt-0.5 text-xs text-ink-faint">{cs.blocked}</div> : null}
      {cs.canUndo ? (
        <div className="mt-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await undo(cs.id);
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Undoing…" : "Undo"}
          </Button>
        </div>
      ) : null}
      {error ? (
        <div className="mt-1.5">
          <ErrorNote error={error} />
        </div>
      ) : null}
    </li>
  );
}

/** The History sheet on the route page: what Gadaboo changed on this trip, with Undo. */
export function ChangeHistory({ tripId, onClose }: { tripId: string; onClose: () => void }) {
  const list = useChangeSets(tripId);
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(panel, onClose);
  useSwipeToClose(panel, onClose);
  const items = list.data?.changeSets ?? [];
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Changes by Gadaboo">
      <button className="stage-backdrop absolute inset-0 bg-board/40" aria-label="Close history" onClick={onClose} />
      <div ref={panel} tabIndex={-1} className="stage-drawer relative flex h-full w-full max-w-md flex-col bg-paper shadow-2xl focus:outline-none">
        <div className="bg-board px-4 py-4 text-amber-soft">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.25em] text-amber-soft/70">History</div>
              <div className="mt-1 text-xl font-semibold text-amber">Changes by Gadaboo</div>
            </div>
            <button onClick={onClose} className="-m-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-board-3" aria-label="Close">
              <XIcon />
            </button>
          </div>
          <p className="mt-2 text-xs text-amber-soft/70">The last 30 days. Undo works until the route is changed after it.</p>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {list.isPending ? <Spinner /> : null}
          {list.error ? <ErrorNote error={list.error} /> : null}
          {list.data && items.length === 0 ? <p className="text-sm text-ink-soft">Gadaboo hasn&apos;t changed anything yet.</p> : null}
          <ul className="space-y-2">
            {items.map((cs) => (
              <HistoryItem key={cs.id} cs={cs} tripId={tripId} />
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

interface Notice {
  id: string;
  text: string;
  routeId: string | null;
  undone: boolean;
}

/**
 * A note when someone else's change by Gadaboo arrives live: "Gadaboo added
 * Chengdu for Sam", with Undo (editors) and See (the History sheet).
 */
export function ChangeNotices({ tripId, canUndo, onSee }: { tripId: string; canUndo: boolean; onSee: () => void }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const undo = useUndo(tripId);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const onChange = (e: Event) => {
      const { detail } = e as ChangeSetEvent;
      if (detail.tripId !== tripId) return;
      const notice = { id: detail.changeSetId, text: changeToastText(detail.summary, detail.actorName, detail.undone), routeId: detail.routeId, undone: detail.undone };
      setNotices((all) => [...all.filter((n) => n.id !== notice.id).slice(-1), notice]);
      timers.push(setTimeout(() => setNotices((all) => all.filter((n) => n !== notice)), 12_000));
    };
    window.addEventListener(CHANGESET_EVENT, onChange);
    return () => {
      window.removeEventListener(CHANGESET_EVENT, onChange);
      for (const t of timers) clearTimeout(t);
    };
  }, [tripId]);

  if (!notices.length) return null;
  const dismiss = (id: string) => setNotices((all) => all.filter((n) => n.id !== id));
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex flex-col items-center gap-2 px-4" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className="pointer-events-auto flex max-w-md items-center gap-3 rounded-xl bg-board px-4 py-2.5 text-sm text-amber-soft shadow-lg" data-testid="change-notice">
          <span className="min-w-0 flex-1">{n.text}</span>
          {canUndo && !n.undone ? (
            <button
              className="min-h-[2.75rem] font-medium text-amber underline-offset-2 hover:underline"
              onClick={async () => {
                setError(null);
                try {
                  await undo(n.id);
                  dismiss(n.id);
                } catch (e) {
                  setError(e);
                  dismiss(n.id);
                  onSee();
                }
              }}
            >
              Undo
            </button>
          ) : null}
          <button
            className="min-h-[2.75rem] font-medium text-amber underline-offset-2 hover:underline"
            onClick={() => {
              dismiss(n.id);
              onSee();
            }}
          >
            See
          </button>
        </div>
      ))}
      {error ? (
        <div className="pointer-events-auto max-w-md">
          <ErrorNote error={error} />
        </div>
      ) : null}
    </div>
  );
}
