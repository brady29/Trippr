"use client";

import type { MediaCoverage } from "@gadaboo/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Panel } from "./ui";

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "–");

/**
 * Photos and clips on idea cards: of the ideas looked up so far (an idea is looked up the first time somebody sees
 * it in Gadaboo Taste), how many have something to show, and where the photos come from. Counts only.
 */
export function DataMedia() {
  const q = useQuery({ queryKey: ["data-media"], queryFn: () => api<MediaCoverage>("/data/media"), staleTime: 60_000 });
  const m = q.data;
  if (!m) return null;
  const none = m.lookedUp - m.withMedia;
  return (
    <Panel title="Photos on idea cards">
      <div className="space-y-3 text-sm" data-testid="data-media">
        {m.lookedUp === 0 ? (
          <p className="text-ink-soft">No idea has been looked up yet. Photos are found the first time somebody sees an idea in Gadaboo Taste.</p>
        ) : (
          <>
            <p>
              Of the <strong>{m.lookedUp.toLocaleString("en-CA")}</strong> ideas looked up so far, <strong>{m.withMedia.toLocaleString("en-CA")}</strong> (
              {pct(m.withMedia, m.lookedUp)}) have a photo or clip and <strong>{none.toLocaleString("en-CA")}</strong> have none.
            </p>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
              <div>
                <dt className="text-xs uppercase tracking-wide text-ink-faint">With a photo</dt>
                <dd>
                  {m.withPhoto.toLocaleString("en-CA")} ({pct(m.withPhoto, m.lookedUp)})
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-ink-faint">With a clip</dt>
                <dd>
                  {m.withClip.toLocaleString("en-CA")} ({pct(m.withClip, m.lookedUp)})
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-ink-faint">With a Flickr photo</dt>
                <dd>
                  {m.withFlickr.toLocaleString("en-CA")} ({pct(m.withFlickr, m.lookedUp)})
                </dd>
              </div>
            </dl>
          </>
        )}
        <p className="text-xs text-ink-soft">
          Photos come from Wikidata and Wikimedia Commons, and from Flickr and other open collections found through Openverse. Each one is shown with its author and
          licence, linked to its own page. Clips are ones the group shared, and short YouTube videos that name the place.
        </p>
      </div>
    </Panel>
  );
}
