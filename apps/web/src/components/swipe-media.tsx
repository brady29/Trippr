"use client";

import type { MediaItem } from "@trippr/contracts";
import { useEffect, useRef, useState } from "react";
import { creditLine } from "@/lib/media";

/**
 * The photo or clip filling a swipe card. Photos cover the card; a Commons
 * clip plays muted and looping; a clip the group shared plays in the
 * platform's own player, only while it's the card on top (so the cards
 * underneath don't load players). Pointer events go to the card, so swiping
 * works over a video too.
 */
export function SwipeMedia({ items, index, active, onBroken }: { items: MediaItem[]; index: number; active: boolean; onBroken: (i: number) => void }) {
  const item = items[index];
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  // A player only starts a moment after its card reaches the top, so a fast swiper doesn't load one per card.
  useEffect(() => {
    setPlaying(false);
    setSound(false);
    if (!active || item?.kind !== "embed") return;
    const t = setTimeout(() => setPlaying(true), 600);
    return () => clearTimeout(t);
  }, [active, item]);
  if (!item) return null;

  /** Clips start muted (browsers only autoplay muted video); this asks the platform's player to turn sound on or off. */
  const toggleSound = () => {
    const win = frame.current?.contentWindow;
    if (!win || item.kind !== "embed") return;
    const on = !sound;
    if (item.provider === "youtube") win.postMessage(JSON.stringify({ event: "command", func: on ? "unMute" : "mute", args: [] }), "*");
    if (item.provider === "tiktok") win.postMessage({ type: on ? "unMute" : "mute", "x-tiktok-player": true }, "*");
    setSound(on);
  };

  return (
    <div className="absolute inset-0 bg-board" data-testid="swipe-media" data-kind={item.kind}>
      {item.kind === "image" ? (
        <img src={item.url} alt="" draggable={false} className="h-full w-full select-none object-cover" referrerPolicy="no-referrer" onError={() => onBroken(index)} />
      ) : item.kind === "video" ? (
        active ? (
          <video
            src={item.url}
            poster={item.poster ?? undefined}
            className="h-full w-full object-cover"
            muted
            autoPlay
            loop
            playsInline
            disablePictureInPicture
            onError={() => onBroken(index)}
          />
        ) : item.poster ? (
          <img src={item.poster} alt="" draggable={false} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
        ) : null
      ) : (
        <>
          {item.poster ? (
            <img src={item.poster} alt="" draggable={false} className="h-full w-full object-cover" referrerPolicy="no-referrer" onError={() => undefined} />
          ) : (
            <div className="grid h-full w-full place-items-center bg-board text-amber-soft/70">
              <span className="font-mono text-xs uppercase tracking-[0.2em]">{item.provider}</span>
            </div>
          )}
          {active && playing ? (
            <iframe
              ref={frame}
              src={item.embedUrl}
              title={`Clip from ${item.credit.source}`}
              className="pointer-events-none absolute inset-0 h-full w-full border-0"
              allow="autoplay; encrypted-media; picture-in-picture"
              referrerPolicy="strict-origin-when-cross-origin"
              loading="lazy"
              data-testid="swipe-embed"
            />
          ) : null}
          {active && playing && item.provider !== "instagram" ? (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                toggleSound();
              }}
              aria-label={sound ? "Turn sound off" : "Turn sound on"}
              aria-pressed={sound}
              className="absolute right-3 top-5 z-20 grid h-9 w-9 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm hover:bg-black/70"
              data-testid="clip-sound"
            >
              <span aria-hidden>{sound ? "🔊" : "🔇"}</span>
            </button>
          ) : null}
          {active && playing ? null : (
            <span className="pointer-events-none absolute left-1/2 top-1/2 grid h-14 w-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/45 text-white" aria-hidden>
              ▶
            </span>
          )}
        </>
      )}
    </div>
  );
}

/** The segments along the top of the card, one per photo or clip, the current one lit. */
export function MediaProgress({ count, index }: { count: number; index: number }) {
  if (count < 2) return null;
  return (
    <div className="pointer-events-none absolute inset-x-3 top-2 z-10 flex gap-1" aria-hidden data-testid="media-progress">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={`h-1 flex-1 rounded-full ${i === index ? "bg-white" : "bg-white/40"}`} />
      ))}
    </div>
  );
}

/** Who made it and under what licence, linked to the file's page; it doesn't start a swipe. */
export function MediaCredit({ item }: { item: MediaItem }) {
  const href = item.kind === "embed" ? item.watchUrl : item.credit.sourceUrl;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto max-w-full truncate rounded bg-black/40 px-1.5 py-0.5 text-[10px] text-white/90 hover:text-white"
      data-testid="media-credit"
    >
      {item.kind === "embed" ? `${creditLine(item)} · Open on ${item.credit.source} ↗` : creditLine(item)}
    </a>
  );
}
