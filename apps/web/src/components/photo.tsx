"use client";

import type { Activity, ActivityRef, Cover } from "@gadaboo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useAuth } from "@/lib/auth";
import { loadMedia } from "@/lib/media";
import { coverAsMedia, coverFromMedia, photoSources } from "@/lib/photo";
import { MediaCredit } from "./swipe-media";
import { keys } from "@/lib/query-keys";

/**
 * A cover photo inside a ticket frame (docs/mindtrip-features-spec.md, feature 4). A plain <img> (Commons and Flickr
 * already serve sized copies): `srcset` at 320, 640 and 1280 px, lazy, decoded off the main thread, in a box of a
 * fixed shape so nothing moves when it arrives. Until then the box is a blurred dark grey. It fades in over 200 ms (not
 * when less motion is asked for), is dimmed a little at night (.photo in globals.css), and has an "i" that shows who
 * took it and its licence, the same credit line the Taste feed shows.
 */

export type PhotoAspect = "16/9" | "4/3" | "1/1" | "3/1";

const ASPECT: Record<PhotoAspect, string> = { "16/9": "aspect-video", "4/3": "aspect-[4/3]", "1/1": "aspect-square", "3/1": "aspect-[3/1]" };

export interface PhotoProps {
  cover: Cover | null | undefined;
  /** The box's shape; "fill" takes the parent's size instead (the parent sets it). */
  aspect?: PhotoAspect | "fill";
  /** What the photo shows, for screen readers; empty when the text beside it already says so. */
  alt?: string;
  /** How wide the photo is drawn, so the browser picks the right copy, e.g. "(min-width: 640px) 33vw, 100vw". */
  sizes?: string;
  /** Load at once (the first thing on a page) instead of when it is about to scroll into view. */
  eager?: boolean;
  /** The "i" credit button. Off for small thumbnails, whose photo is credited where it is shown large. */
  credit?: boolean;
  className?: string;
  /** Laid over the photo, e.g. a city name on a gradient. */
  children?: ReactNode;
}

export function Photo({ cover, aspect = "16/9", alt = "", sizes = "100vw", eager = false, credit = true, className = "", children }: PhotoProps) {
  const sources = photoSources(cover);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showCredit, setShowCredit] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  const src = sources?.src;
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
    // A photo already in the browser's cache has finished before React could listen for it.
    if (img.current?.complete && img.current.naturalWidth > 0) setLoaded(true);
  }, [src]);

  const shape = aspect === "fill" ? "h-full w-full" : `w-full ${ASPECT[aspect]}`;
  return (
    <div className={`photo-frame relative overflow-hidden bg-board ${shape} ${className}`} data-testid="photo" data-loaded={loaded || undefined}>
      <div className="photo-placeholder absolute inset-0" aria-hidden />
      {sources && !failed ? (
        <img
          ref={img}
          src={sources.src}
          srcSet={sources.srcSet || undefined}
          sizes={sources.srcSet ? sizes : undefined}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className="photo absolute inset-0 h-full w-full object-cover"
          data-shown={loaded || undefined}
        />
      ) : null}
      {children}
      {credit && cover && sources && !failed ? (
        <div className="absolute bottom-1.5 right-1.5 z-10 flex max-w-[calc(100%-0.75rem)] items-center justify-end gap-1">
          {showCredit ? <MediaCredit item={coverAsMedia(cover, sources.src)} /> : null}
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setShowCredit((v) => !v);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            className="tap grid h-5 w-5 shrink-0 place-items-center rounded-full bg-black/45 font-serif text-[11px] font-semibold italic text-white/90 hover:bg-black/60 hover:text-white"
            aria-label={showCredit ? "Hide photo credit" : "Photo credit"}
            aria-expanded={showCredit}
            data-testid="photo-credit-button"
          >
            i
          </button>
        </div>
      ) : null}
    </div>
  );
}

// --- covers for ideas that have none yet -----------------------------------------------------------------------

/** True once the element is near the screen (and stays true). Without IntersectionObserver, at once. */
export function useNearScreen<T extends Element>(margin = "300px"): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        watch.disconnect();
      }
    }, { rootMargin: margin });
    watch.observe(el);
    return () => watch.disconnect();
  }, [near, margin]);
  return [ref, near];
}

/**
 * An idea's cover: its own (from the catalogue), else the first photo the media lookup finds, asked for only once
 * the idea scrolls near the screen. Ideas that come into view together are looked up together, 20 to a request
 * (lib/media.ts), and the answers are cached like the Taste feed's.
 */
export function useIdeaCover(tripId: string, activity: Pick<Activity | ActivityRef, "id" | "cover">, near: boolean): Cover | null {
  const ready = useAuth().status === "signedIn";
  const own = activity.cover ?? null;
  const media = useQuery({
    queryKey: keys.media(tripId, activity.id),
    queryFn: () => loadMedia(tripId, activity.id),
    enabled: ready && near && !own,
    staleTime: 60 * 60 * 1000,
    retry: 1,
  });
  return own ?? coverFromMedia(media.data);
}

/** <Photo> for an idea: its cover, or one looked up as it comes into view. */
export function IdeaPhoto({ tripId, activity, ...rest }: Omit<PhotoProps, "cover"> & { tripId: string; activity: Pick<Activity | ActivityRef, "id" | "cover"> }) {
  const [ref, near] = useNearScreen<HTMLDivElement>();
  const cover = useIdeaCover(tripId, activity, near);
  const fill = rest.aspect === "fill";
  return (
    <div ref={ref} className={fill ? "h-full w-full" : "w-full"}>
      <Photo cover={cover} {...rest} />
    </div>
  );
}
