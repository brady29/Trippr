"use client";

import type { ChangeSetLive, ChatLive, TripDetail, TripListItem } from "@gadaboo/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/toast";
import { API_URL, authHeaders } from "./api";
import { useAuth } from "./auth";
import { applyChatLive, CHAT_OPEN } from "./chat";
import { forgetTrip, keys, tripRouteIds } from "./queries";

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

/** Stop listening after this long without any interaction, so idle tabs don't keep the API busy. */
const IDLE_MS = 15 * 60_000;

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
    let backoff = 2000;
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
      if (change.kind === "changeset") void qc.invalidateQueries({ queryKey: ["changesets", tripId] });
      // Chat messages for everyone, you included (your message from another tab, @gadaboo answering you).
      if (change.kind === "chat") return void applyChatLive(qc, tripId, change, myId, CHAT_OPEN.has(tripId));
      if (change.by === myId) return;
      switch (change.kind) {
        case "route":
          void qc.invalidateQueries({ queryKey: keys.route(change.routeId) });
          void qc.invalidateQueries({ queryKey: keys.library(change.routeId) });
          void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
          void qc.invalidateQueries({ queryKey: ["compare"] });
          void qc.invalidateQueries({ queryKey: ["bookings"] });
          break;
        case "trip":
        case "members":
          void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
          void qc.invalidateQueries({ queryKey: ["route"] });
          break;
        case "inbox":
          void qc.invalidateQueries({ queryKey: ["inbox", tripId] });
          void qc.invalidateQueries({ queryKey: ["instagram", tripId] });
          break;
        case "expenses":
          void qc.invalidateQueries({ queryKey: ["expenses", tripId] });
          break;
        case "todos":
          void qc.invalidateQueries({ queryKey: ["todos", tripId] });
          break;
        case "changeset":
          window.dispatchEvent(new CustomEvent(CHANGESET_EVENT, { detail: { ...change, tripId } }));
          break;
        case "activities":
          void qc.invalidateQueries({ queryKey: ["library"] });
          void qc.invalidateQueries({ queryKey: ["trip-activities"] });
          void qc.invalidateQueries({ queryKey: ["route"] });
          // Bookings made in Gadaboo (feature 3) settle with an "activities" change.
          void qc.invalidateQueries({ queryKey: ["booking-records", tripId] });
          break;
      }
    };

    const connect = async () => {
      if (stopped || controller || document.visibilityState !== "visible") return;
      controller = new AbortController();
      try {
        const res = await fetch(`${API_URL}/trips/${tripId}/live`, {
          headers: await authHeaders(),
          signal: controller.signal,
        });
        // Not there for you any more. Only for a trip on your list: a link to someone else's trip just shows its error.
        if (res.status === 404 && qc.getQueryData<TripListItem[]>(keys.trips)?.some((t) => t.id === tripId)) {
          controller = null;
          return leaveTrip(null);
        }
        if (!res.ok || !res.body) throw new Error(`live ${res.status}`);
        setConnected(true);
        backoff = 2000;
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
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (!event || !data) continue;
            if (event === "presence") setPresent(JSON.parse(data) as Present[]);
            if (event === "change") onChange(JSON.parse(data) as Change);
          }
        }
      } catch {
        /* aborted or network error: reconnect below */
      }
      controller = null;
      setConnected(false);
      setPresent([]);
      if (!stopped && !away && document.visibilityState === "visible") {
        retry = setTimeout(() => void connect(), soon ? 0 : backoff);
        if (!soon) backoff = Math.min(backoff * 2, 30_000);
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
      void qc.invalidateQueries({ queryKey: ["route"], predicate: (q) => routes.has(String(q.queryKey[1])) });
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
