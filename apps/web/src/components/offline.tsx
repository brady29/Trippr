"use client";

import { useMutationState, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useAuth } from "@/lib/auth";
import { flushOutbox, listOutbox } from "@/lib/outbox";
import { restore, startPersisting } from "@/lib/persist";
import { useToast } from "./toast";
import { refreshAfter } from "@/lib/query-keys";

const subscribe = (on: () => void) => {
  window.addEventListener("online", on);
  window.addEventListener("offline", on);
  return () => {
    window.removeEventListener("online", on);
    window.removeEventListener("offline", on);
  };
};

/** Whether the browser thinks it's online (true on the server). */
export function useOnline() {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
}

/**
 * Planning often happens on hotel or café Wi-Fi. When the connection drops,
 * say so, and say how many changes are waiting: they save on their own when
 * it's back (mutations pause while offline and retry network failures).
 * Signed in from this device's copy, say what you're looking at.
 */
export function OfflineBanner() {
  const online = useOnline();
  const { offline: savedCopy } = useAuth();
  const waiting = useMutationState({ filters: { status: "pending" }, select: (m) => m.state.isPaused }).filter(Boolean).length;
  if (online && !waiting && !savedCopy) return null;
  const changes = waiting ? `${waiting} change${waiting === 1 ? "" : "s"} will save when the connection is back; keep this tab open.` : "";
  return (
    <div className="sticky top-0 z-30 flex items-center justify-center gap-2 bg-warn px-4 py-1.5 text-center text-xs font-medium text-on-warn print:hidden" role="status" aria-live="polite" data-testid="offline-banner">
      {online && !savedCopy
        ? `Reconnecting… ${waiting} change${waiting === 1 ? "" : "s"} waiting to save.`
        : `${online ? "I can't reach the server right now." : "You're offline."} Here's what this device saved. ${changes || "New expenses stay here and I'll send them later."}`}
    </div>
  );
}

/**
 * Keeps the app usable without a connection: restores this account's saved
 * answers, keeps saving them, sends expenses recorded offline when the API
 * answers again, and installs the service worker that serves the app itself.
 */
export function OfflineManager() {
  const qc = useQueryClient();
  const toast = useToast();
  const { me, status } = useAuth();
  const userId = status === "signedIn" ? me?.id : undefined;

  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_DISABLE_SW === "1") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* Offline pages just won't be available. */
    });
  }, []);

  useEffect(() => {
    if (!userId) return;
    let stop = () => {};
    let cancelled = false;
    void restore(qc, userId).finally(() => {
      if (!cancelled) stop = startPersisting(qc, userId);
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [qc, userId]);

  useEffect(() => {
    // Only the visible app sends the outbox: never the hidden frames that save pages, or it could go twice.
    if (!userId || window.self !== window.top) return;
    let running = false;
    const flush = async () => {
      if (running || !navigator.onLine || !(await listOutbox(userId)).length) return;
      running = true;
      try {
        // One tab at a time: another tab already sending holds the lock, and this one skips this round.
        const result =
          typeof navigator !== "undefined" && "locks" in navigator
            ? await navigator.locks.request("trippr-outbox", { ifAvailable: true }, (lock) => (lock ? flushOutbox(userId) : null))
            : await flushOutbox(userId);
        if (!result) return;
        const { sent, refused } = result;
        if (sent.length) {
          refreshAfter(qc, { kind: "expenses" });
          toast(`${sent.length} expense${sent.length === 1 ? "" : "s"} recorded offline ${sent.length === 1 ? "is" : "are"} now saved`, "ok");
        }
        for (const r of refused) toast(`I couldn't save "${r.item.label}": ${r.message}`, "error");
      } finally {
        running = false;
      }
    };
    void flush();
    window.addEventListener("online", flush);
    const timer = setInterval(flush, 60_000);
    return () => {
      window.removeEventListener("online", flush);
      clearInterval(timer);
    };
  }, [qc, toast, userId]);

  return null;
}

/** When the trip was last saved on this device for offline use, per trip. */
const SAVED_KEY = (tripId: string) => `trippr.offline.${tripId}`;

export function useSavedForOffline(tripId: string) {
  const [savedAt, setSavedAt] = useState<number | null>(null);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SAVED_KEY(tripId));
      setSavedAt(raw ? Number(raw) : null);
    } catch {
      setSavedAt(null);
    }
  }, [tripId]);
  const mark = (at: number) => {
    setSavedAt(at);
    try {
      localStorage.setItem(SAVED_KEY(tripId), String(at));
    } catch {
      /* not remembered */
    }
  };
  return { savedAt, mark };
}

/**
 * Open each page in a hidden frame so the service worker saves the page and
 * its code, and the page's own answers are saved for this account. One at a
 * time, each given a few seconds to load its data.
 */
export async function warmPages(paths: string[], onProgress: (done: number) => void, settleMs = 3500): Promise<void> {
  for (let i = 0; i < paths.length; i++) {
    await new Promise<void>((resolve) => {
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;width:1024px;height:768px;left:-10000px;top:0;border:0;visibility:hidden";
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      const done = () => {
        frame.remove();
        resolve();
      };
      const giveUp = setTimeout(done, 20_000);
      frame.onload = () => {
        clearTimeout(giveUp);
        setTimeout(done, settleMs);
      };
      frame.src = paths[i]!;
      document.body.append(frame);
    });
    onProgress(i + 1);
  }
}

/** A grey block the shape of content that's on its way. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-paper-2 ${className}`} aria-hidden />;
}

/** The route editor while it loads: a board, a strip, and stop cards. */
export function RouteSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the route" data-testid="route-skeleton">
      <div className="bg-board px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-3">
          <div className="h-3 w-40 animate-pulse rounded bg-board-3" />
          <div className="h-7 w-56 animate-pulse rounded bg-board-3" />
          <div className="h-9 w-full animate-pulse rounded bg-board-3" />
        </div>
      </div>
      {/* The same columns as the page it stands in for, so nothing jumps when the route arrives. */}
      <div className="@container">
        <div className="mx-auto grid max-w-6xl grid-cols-1 gap-5 px-4 py-5 sm:px-6 @[56rem]:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-44" />
            ))}
          </div>
          <div className="space-y-4">
            <Skeleton className="h-56" />
            <Skeleton className="h-40" />
          </div>
        </div>
      </div>
    </div>
  );
}
