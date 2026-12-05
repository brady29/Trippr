"use client";

import type { MediaItem } from "@trippr/contracts";
import { useEffect, useRef, useState } from "react";
import { listenMessages, playMessages, playerSrc, readClipState, soundMessage, type ClipState } from "@/lib/clip-player";
import { creditLine } from "@/lib/media";

/** How long a loaded player gets to start by itself before the card lets a tap through to it. */
const STUCK_AFTER_MS = 3000;
/** When to ask the player again to play, after it loads. */
const PLAY_RETRIES_MS = [0, 500, 1500];

/**
 * The photo or clip filling a swipe card. Photos cover the card; a Commons
 * clip plays muted and looping; a clip the group shared plays in the
 * platform's own player, only while it's the card on top (so the cards
 * underneath don't load players).
 *
 * A playing clip takes no pointer events, so swiping works over it. A clip
 * starts by itself, muted: the address asks for it and the player is asked
 * again once it loads. Where the phone still refuses (low power mode, a
 * browser inside another app), the player says it isn't playing, and a window
 * in the middle of the card then lets a tap through to the player's own play button.
 * Instagram's player never starts by itself, so it is like that from the start.
 */
export function SwipeMedia({ items, index, active, onBroken }: { items: MediaItem[]; index: number; active: boolean; onBroken: (i: number) => void }) {
  const item = items[index];
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  /** loading: not known yet. playing: the player said so. stuck: loaded but not playing, so a tap goes to the player. */
  const [clip, setClip] = useState<"loading" | "playing" | "stuck">("loading");
  const [loaded, setLoaded] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const provider = item?.kind === "embed" ? item.provider : null;
  // A player only starts a moment after its card reaches the top, so a fast swiper doesn't load one per card.
  useEffect(() => {
    setPlaying(false);
    setSound(false);
    setClip("loading");
    setLoaded(false);
    if (!active || item?.kind !== "embed") return;
    const t = setTimeout(() => setPlaying(true), 600);
    return () => clearTimeout(t);
  }, [active, item]);

  // Once the player has loaded: ask it to report its state and to play, and hear what it says.
  useEffect(() => {
    if (!loaded || !provider) return;
    if (provider === "instagram") {
      setClip("stuck");
      return;
    }
    const send = (messages: unknown[]) => {
      const win = frame.current?.contentWindow;
      if (win) for (const m of messages) win.postMessage(m, "*");
    };
    let state: ClipState | null = null;
    let late = false;
    // Only a clip that never played can be stuck, and only once the player has answered and said it isn't playing:
    // a player that says nothing is left as it was, and one that is buffering is on its way.
    const check = () => {
      if (state === "playing") setClip("playing");
      else if (late && state === "waiting") setClip((c) => (c === "loading" ? "stuck" : c));
    };
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const next = readClipState(provider, e.data);
      if (!next) return;
      state = next;
      check();
    };
    window.addEventListener("message", onMessage);
    send(listenMessages(provider));
    const timers = PLAY_RETRIES_MS.map((ms) => setTimeout(() => state !== "playing" && send(playMessages(provider)), ms));
    timers.push(
      setTimeout(() => {
        late = true;
        check();
      }, STUCK_AFTER_MS),
    );
    return () => {
      window.removeEventListener("message", onMessage);
      for (const t of timers) clearTimeout(t);
    };
  }, [loaded, provider]);
  if (!item) return null;

  /** Clips start muted (browsers only autoplay muted video); this asks the platform's player to turn sound on or off. */
  const toggleSound = () => {
    const win = frame.current?.contentWindow;
    if (!win || item.kind !== "embed") return;
    const on = !sound;
    const message = soundMessage(item.provider, on);
    if (message) win.postMessage(message, "*");
    setSound(on);
  };
  const stuck = clip === "stuck";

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
              src={playerSrc(item.provider, item.embedUrl, window.location.origin)}
              title={`Clip from ${item.credit.source}`}
              className={`absolute inset-0 h-full w-full border-0 ${stuck ? "" : "pointer-events-none"}`}
              allow="autoplay; encrypted-media; picture-in-picture"
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => setLoaded(true)}
              data-testid="swipe-embed"
              data-clip={clip}
            />
          ) : null}
          {active && playing && stuck ? (
            <>
              {/* Only a window in the middle, over the player's play button, belongs to the player. Everything around it
                  is still the card: it steps through the photos and starts a swipe, and a drag there can't scroll the page. */}
              <div className="absolute inset-x-0 top-0 z-[5] h-[36%]" aria-hidden />
              <div className="absolute inset-x-0 bottom-0 z-[5] h-[36%]" aria-hidden />
              <div className="absolute left-0 top-[36%] z-[5] h-[28%] w-[30%]" aria-hidden />
              <div className="absolute right-0 top-[36%] z-[5] h-[28%] w-[30%]" aria-hidden />
              <span className="pointer-events-none absolute left-1/2 top-[66%] z-[5] -translate-x-1/2 whitespace-nowrap rounded-full bg-black/60 px-3 py-1 text-xs font-medium text-white" data-testid="clip-tap-hint">
                Tap the video to play it
              </span>
            </>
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
