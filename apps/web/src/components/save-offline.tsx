"use client";

import { useEffect, useState } from "react";
import { cacheCovers } from "@/lib/cover-cache";
import { routeCoverUrls } from "@/lib/photo";
import { useRoute } from "@/lib/queries";
import { useOnline, useSavedForOffline, warmPages } from "./offline";
import { Button, Panel } from "./ui";

/** The pages worth having on a phone with no signal: where to be, what's booked, who owes what. */
export function offlinePages(tripId: string, currentRouteId: string | null): string[] {
  const base = `/trips/${tripId}`;
  return [base, `${base}/today`, ...(currentRouteId ? [`${base}/routes/${currentRouteId}`] : []), `${base}/itinerary`, `${base}/bookings`, `${base}/to-book`, `${base}/expenses`, `${base}/todos`, `${base}/print`];
}

const when = (at: number) => new Date(at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });

/**
 * Save the trip on this device: each important page is opened once in the
 * background, so the page and everything it shows open later without a
 * connection (on a plane, on a train, or where Gadaboo can't be reached).
 */
export function SaveOffline({ tripId, currentRouteId }: { tripId: string; currentRouteId: string | null }) {
  const online = useOnline();
  const { savedAt, mark } = useSavedForOffline(tripId);
  const [progress, setProgress] = useState<{ done: number; total: number; photos?: boolean } | null>(null);
  const route = useRoute(currentRouteId ?? "");
  const [supported, setSupported] = useState(true);
  useEffect(() => setSupported("serviceWorker" in navigator && "indexedDB" in window), []);

  const save = async () => {
    const pages = offlinePages(tripId, currentRouteId);
    setProgress({ done: 0, total: pages.length });
    await warmPages(pages, (done) => setProgress({ done, total: pages.length }));
    // The stops' and planned places' photos, at the size the cards show them.
    const photos = route.data ? routeCoverUrls(route.data) : [];
    if (photos.length) {
      setProgress({ done: 0, total: photos.length, photos: true });
      await cacheCovers(photos, (done) => setProgress({ done, total: photos.length, photos: true }));
    }
    mark(Date.now());
    setProgress(null);
  };

  return (
    <Panel title="Offline">
      <div className="space-y-2 text-sm" data-testid="save-offline">
        <p className="text-ink-soft">
          Keep today&apos;s plan, the itinerary, bookings, expenses and the stops&apos; photos on this device for when there&apos;s no signal. I&apos;ll send any expenses you add offline once you&apos;re connected again.
        </p>
        {savedAt ? (
          <p className="text-xs text-ok" data-testid="saved-at">
            Saved {when(savedAt)}. It stays up to date as you use the app.
          </p>
        ) : null}
        {progress ? (
          <p className="text-xs text-ink-soft" role="status">
            Saving {progress.photos ? "photo" : "page"} {Math.min(progress.done + 1, progress.total)} of {progress.total}…
          </p>
        ) : null}
        <Button size="sm" onClick={() => void save()} disabled={!online || !supported || progress !== null} data-testid="save-offline-button">
          {savedAt ? "Save again" : "Save for offline"}
        </Button>
        {!supported ? <p className="text-xs text-ink-faint">This browser can&apos;t keep pages offline.</p> : null}
        <p className="text-xs text-ink-faint">On a phone, add Gadaboo to the home screen to open it like an app.</p>
      </div>
    </Panel>
  );
}
