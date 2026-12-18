"use client";

import type { ChangeSetLive, ChatLive, TripDetail, TripListItem } from "@gadaboo/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/toast";
import { ApiError } from "./api";
import { useAuth } from "./auth";
import { applyChatLive, CHAT_OPEN } from "./chat";
import { eventStream } from "./event-stream";
import { FIRST_RETRY_MS, IDLE_MS, mayConnect, nextRetry, retriesAfterEnd } from "./live-policy";
import { forgetTrip, tripRouteIds } from "./queries";
import { keys, refreshAfter } from "./query-keys";

export interface Present {
  id: string;
  name: string;
}

type Change = (
  | { kind: "route"; routeId: string }
  | { kind: "trip" }
  | { kind: "activities" }
  | { kind: "members" }
  | { kind: "inbox" }
  | { kind: "expenses" }
  | { kind: "todos" }
  | { kind: "deleted" }
  | ChangeSetLive
  | ChatLive
) & {
  by: string;
};

/** The window event a change made or undone by someone else (through Gadaboo) arrives as; the route page shows it. */
export const CHANGESET_EVENT = "gadaboo:changeset";
export type ChangeSetEvent = CustomEvent<ChangeSetLive & { tripId: string; by: string }>;

/**
 * Listens to the trip's server-sent events while the tab is visible and in
 * use. Other people's changes refetch the affected queries; your own are
 * already applied optimistically, so they are ignored.
 */
export function useTripLive(tripId: string | undefined): { present: Present[]; connected: boolean } {
  const { status, me } = useAuth();
  const qc = useQueryClient();
  const [present, setPresent] = useState<Present[]>([]);
  const [connected, setConnected] = useState(false);
  const myId = me?.id;
  // Kept in a ref so a new router or toast function never restarts the connection.
  const router = useRouter();
  const toast = useToast();
  const leave = useRef({ router, toast });
  useEffect(() => {
    leave.current = { router, toast };
  }, [router, toast]);

  useEffect(() => {
    if (!tripId || status !== "signedIn") return;
    let controller: AbortController | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let backoff = FIRST_RETRY_MS;
    let stopped = false;
    // The trip is gone: once this page has gone too, its cached answers are forgotten (see the cleanup below).
    let gone = false;
    // Stopped listening because you're away (idle, or the tab hidden): the stream ending then is no dropped connection
    // to retry; it waits for you, and you get a catch-up when you're back.
    // (A tab opened in the background starts away: it connects when you first look at it.)
    let away = document.visibilityState !== "visible";
    // Back before the stopped stream had finished closing: it reconnects as soon as it has, not after a backoff.
    let soon = false;

    /**
     * There's nothing left here: back to My trips, with a word on why. `deletedBy` is who deleted it, from the live
     * change; null when the stream itself says the trip isn't there (deleted while this tab wasn't listening, or
     * you were taken off it).
     */
    const leaveTrip = (deletedBy: string | null) => {
      const name =
        qc.getQueryData<TripDetail>(keys.trip(tripId))?.trip.name ?? qc.getQueryData<TripListItem[]>(keys.trips)?.find((t) => t.id === tripId)?.name ?? "This trip";
      gone = true;
      stopped = true;
      disconnect();
      // Off the list at once; the rest of its cache goes when the page does, so nothing here asks for it again.
      qc.setQueryData<TripListItem[]>(keys.trips, (list) => list?.filter((t) => t.id !== tripId));
      leave.current.router.replace("/");
      if (deletedBy === null) leave.current.toast(`${name} isn't one of your trips any more: it was deleted, or you were taken off it.`, "ok");
      else if (deletedBy !== myId) leave.current.toast(`${name} was deleted by an owner.`, "ok");
    };

    const onChange = (change: Change) => {
      // An owner deleted the trip (perhaps you, in another tab).
      if (change.kind === "deleted") return leaveTrip(change.by);
      // History changes for everyone, you included (an undo in another tab).
      if (change.kind === "changeset") refreshAfter(qc, { kind: "history", tripId });
      // Chat messages for everyone, you included (your message from another tab, @gadaboo answering you).
      if (change.kind === "chat") return void applyChatLive(qc, tripId, change, myId, CHAT_OPEN.has(tripId));
      if (change.by === myId) return;
      switch (change.kind) {
        case "route":
          // The API sends this for every Route edit, plans included, without saying which. The Idea lists are left
          // alone (as before): they hold open search answers, and each Stop's library is refreshed anyway.
          refreshAfter(qc, { kind: "route", tripId, routeId: change.routeId });
          break;
        case "trip":
          refreshAfter(qc, { kind: "trip", tripId });
          break;
        case "members":
          refreshAfter(qc, { kind: "members", tripId });
          break;
        case "inbox":
          refreshAfter(qc, { kind: "inbox", tripId });
          break;
        case "expenses":
          refreshAfter(qc, { kind: "expenses", tripId });
          break;
        case "todos":
          refreshAfter(qc, { kind: "todos", tripId });
          break;
        case "changeset":
          window.dispatchEvent(new CustomEvent(CHANGESET_EVENT, { detail: { ...change, tripId } }));
          break;
        case "activities":
          // The API sends "activities" for an Idea (votes and comments included), for an Area or a hotel, and when a
          // booking made in Gadaboo (feature 3) settles, without saying which.
          refreshAfter(qc, { kind: "idea", tripId });
          refreshAfter(qc, { kind: "stayOptions" });
          refreshAfter(qc, { kind: "booking", tripId });
          break;
      }
    };

    const visible = () => document.visibilityState === "visible";

    const connect = async () => {
      if (controller || !mayConnect({ stopped, visible: visible() })) return;
      controller = new AbortController();
      try {
        await eventStream(`/trips/${tripId}/live`, {
          signal: controller.signal,
          onOpen: () => {
            setConnected(true);
            backoff = FIRST_RETRY_MS;
          },
          onFrame: ({ event, data }) => {
            if (event === "presence") setPresent(JSON.parse(data) as Present[]);
            if (event === "change") onChange(JSON.parse(data) as Change);
          },
        });
      } catch (e) {
        // Not there for you any more. Only for a trip on your list: a link to someone else's trip just shows its error.
        if (e instanceof ApiError && e.status === 404 && qc.getQueryData<TripListItem[]>(keys.trips)?.some((t) => t.id === tripId)) {
          controller = null;
          return leaveTrip(null);
        }
        /* aborted, turned down or a network error: reconnect below */
      }
      controller = null;
      setConnected(false);
      setPresent([]);
      if (retriesAfterEnd({ stopped, away, visible: visible() })) {
        const next = nextRetry(backoff, soon);
        retry = setTimeout(() => void connect(), next.wait);
        backoff = next.backoff;
        soon = false;
      }
    };

    const disconnect = () => {
      clearTimeout(retry);
      controller?.abort();
    };

    const goAway = () => {
      away = true;
      disconnect();
    };

    const onActivity = () => {
      clearTimeout(idle);
      idle = setTimeout(goAway, IDLE_MS);
      // Only coming back from away catches up. A connection that dropped is the retry timer's to restore, with its
      // backoff, however much you scroll meanwhile.
      if (!away) return;
      away = false;
      // Catch up on anything missed while away, then listen again. (If the trip has gone meanwhile, its "not found"
      // sends you back to My trips: see ScreenError.) This trip's routes only: other trips cached on this device
      // haven't changed for being away from this one.
      const routes = tripRouteIds(qc, tripId);
      void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
      void qc.invalidateQueries({ queryKey: keys.all.routes, predicate: (q) => routes.has(String(q.queryKey[1])) });
      if (controller) soon = true;
      else void connect();
    };

    const onVisibility = () => (document.visibilityState === "visible" ? onActivity() : goAway());
    const activityEvents = ["pointerdown", "keydown", "scroll", "touchstart"] as const;

    void connect();
    idle = setTimeout(goAway, IDLE_MS);
    document.addEventListener("visibilitychange", onVisibility);
    for (const e of activityEvents) window.addEventListener(e, onActivity, { passive: true });

    return () => {
      stopped = true;
      disconnect();
      if (gone) forgetTrip(qc, tripId);
      clearTimeout(idle);
      document.removeEventListener("visibilitychange", onVisibility);
      for (const e of activityEvents) window.removeEventListener(e, onActivity);
    };
  }, [tripId, status, myId, qc]);

  return { present, connected };
}
