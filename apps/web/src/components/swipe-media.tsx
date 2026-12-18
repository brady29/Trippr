"use client";

import type { MediaItem } from "@gadaboo/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { listenMessages, pauseMessages, playMessages, playerSrc, readClipState, soundMessage, type ClipState } from "@/lib/clip-player";
import { creditLine } from "@/lib/media";
import { SoundOffIcon, SoundOnIcon } from "./icons";
import { SwapIcon } from "./motion";

/** How each clip host writes its own name. */
const PROVIDER_NAME: Record<"youtube" | "tiktok" | "instagram", string> = { youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram" };

/** How long a loaded player gets to start by itself before the card lets a tap through to it. */
const STUCK_AFTER_MS = 3000;
/** When to ask the player again to play, after it loads. */
const PLAY_RETRIES_MS = [0, 500, 1500];
/** How long a player gets to obey a tap that asked it to play, before the tap is let through to the player itself. */
const TAP_WAIT_MS = 900;

/**
 * A photo filling the screen without losing most of it. A tall photo covers the card. A wide or square one would be
 * cut down to a narrow strip on a phone, so it is shown whole, over a blurred copy of itself that fills the rest.
 */
function Photo({ src, width, height, onError }: { src: string; width?: number | null; height?: number | null; onError?: () => void }) {
  const tall = Boolean(width && height && width / height < 0.8);
  return (
    <>
      {tall ? null : <div className="absolute inset-0 scale-125 bg-cover bg-center blur-2xl brightness-[0.6]" style={{ backgroundImage: `url(${JSON.stringify(src)})` }} aria-hidden />}
      <img
        src={src}
        alt=""
        draggable={false}
        className={`relative h-full w-full select-none ${tall ? "object-cover" : "object-contain"}`}
        referrerPolicy="no-referrer"
        onError={onError}
      />
    </>
  );
}

/**
 * One photo or clip, filling the card. Photos cover it; a Commons clip plays
 * muted and looping; a clip the group shared plays in the platform's own
 * player, only while it is the one showing on the top card (so the others
 * don't load players).
 *
 * A clip's player takes no pointer events, so every swipe works over it: the
 * card hears the tap instead (`tap` counts them) and tells the player to
 * pause or play. A clip starts by itself, muted: the address asks for it and
 * the player is asked again once it loads. Where the phone still refuses (low
 * power mode, a browser inside another app), the player says it isn't
 * playing, and a small window in the middle of the card then lets a tap
 * through to the player's own play button. Instagram's player never starts by itself and
 * can't be told to, so it is like that from the start.
 */
function MediaSlide({ item, active, tap, onBroken }: { item: MediaItem; active: boolean; tap: number; onBroken: () => void }) {
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  /** loading: not known yet. playing: the player said so. stuck: loaded but won't play when asked, so a tap goes to the player. */
  const [clip, setClip] = useState<"loading" | "playing" | "stuck">("loading");
  const [loaded, setLoaded] = useState(false);
  /** What the person last asked for with a tap: true is play (also the start), false is pause. */
  const [wanted, setWanted] = useState(true);
  const frame = useRef<HTMLIFrameElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  /** What the player last said about itself; null until it says anything. */
  const heard = useRef<ClipState | null>(null);
  const provider = item.kind === "embed" ? item.provider : null;
  const send = useCallback((messages: unknown[]) => {
    const win = frame.current?.contentWindow;
    if (win) for (const m of messages) win.postMessage(m, "*");
  }, []);

  // A player only starts a moment after its card reaches the top, so a fast swiper doesn't load one per card.
  useEffect(() => {
    setPlaying(false);
    setSound(false);
    setClip("loading");
    setLoaded(false);
    setWanted(true);
    heard.current = null;
    if (!active || item.kind !== "embed") return;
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
    let late = false;
    // Only a clip that never played can be stuck here, and only once the player has answered and said it isn't
    // playing: a player that says nothing is left as it was, and one that is buffering is on its way.
    const check = () => {
      if (heard.current === "playing") setClip("playing");
      else if (late && heard.current === "waiting") setClip((c) => (c === "loading" ? "stuck" : c));
    };
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const next = readClipState(provider, e.data);
      if (!next) return;
      heard.current = next;
      check();
    };
    window.addEventListener("message", onMessage);
    send(listenMessages(provider));
    const timers = PLAY_RETRIES_MS.map((ms) => setTimeout(() => heard.current !== "playing" && send(playMessages(provider)), ms));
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
  }, [loaded, provider, send]);

  // A tap on the card: pause a playing clip, play a paused one.
  const lastTap = useRef(tap);
  useEffect(() => {
    if (tap === lastTap.current) return;
    lastTap.current = tap;
    if (!active) return;
    if (item.kind === "video") {
      const v = video.current;
      if (!v) return;
      if (v.paused) void v.play().catch(() => undefined);
      else v.pause();
      setWanted(v.paused ? false : true);
      return;
    }
    if (item.kind !== "embed") return;
    // Tapped before the player was put on the card: put it there now.
    if (!playing) return setPlaying(true);
    // Instagram's player takes its own taps through the window.
    if (item.provider === "instagram" || !loaded) return;
    // What the player says wins over what was last asked for: it may have been paused or started some other way.
    const isPlaying = heard.current ? heard.current !== "waiting" : wanted;
    if (isPlaying) {
      send(pauseMessages(item.provider));
      setWanted(false);
      return;
    }
    send(playMessages(item.provider, !sound));
    setWanted(true);
    // If the player hears the tap and still won't play, only a tap on the player itself can start it.
    const t = setTimeout(() => heard.current === "waiting" && setClip("stuck"), TAP_WAIT_MS);
    return () => clearTimeout(t);
    // Only a new tap runs this; the rest is read as it stands at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tap]);

  /** Clips start muted (browsers only autoplay muted video); this asks the platform's player to turn sound on or off. */
  const toggleSound = () => {
    if (item.kind !== "embed") return;
    const on = !sound;
    const message = soundMessage(item.provider, on);
    if (message) send([message]);
    setSound(on);
  };
  const stuck = clip === "stuck";

  if (item.kind === "image") {
    return <Photo src={item.url} width={item.width} height={item.height} onError={onBroken} />;
  }
  if (item.kind === "video") {
    return active ? (
      <>
        <video
          ref={video}
          src={item.url}
          poster={item.poster ?? undefined}
          className="h-full w-full object-contain"
          muted
          autoPlay
          loop
          playsInline
          disablePictureInPicture
          onError={onBroken}
        />
        {wanted ? null : <PlayMark />}
      </>
    ) : item.poster ? (
      <Photo src={item.poster} />
    ) : null;
  }
  return (
    <>
      {item.poster ? (
        <Photo src={item.poster} />
      ) : (
        <div className="grid h-full w-full place-items-center bg-board text-amber-soft/70">
          <span className="text-xs">{PROVIDER_NAME[item.provider]}</span>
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
          data-wanted={wanted ? "play" : "pause"}
        />
      ) : null}
      {active && playing && stuck ? (
        <>
          {/* Only a small window in the middle, over the player's play button, belongs to the player. Everything
              around it is still the card, so a swipe that starts almost anywhere on the clip still works. */}
          <div className="absolute inset-x-0 top-0 z-[5] h-[calc(50%-3.5rem)]" aria-hidden />
          <div className="absolute inset-x-0 bottom-0 z-[5] h-[calc(50%-3.5rem)]" aria-hidden />
          <div className="absolute left-0 top-[calc(50%-3.5rem)] z-[5] h-28 w-[calc(50%-3.5rem)]" aria-hidden />
          <div className="absolute right-0 top-[calc(50%-3.5rem)] z-[5] h-28 w-[calc(50%-3.5rem)]" aria-hidden />
          <span className="pointer-events-none absolute left-1/2 top-[calc(50%+4.25rem)] z-[5] -translate-x-1/2 whitespace-nowrap rounded-full bg-black/60 px-3 py-1 text-xs font-medium text-white" data-testid="clip-tap-hint">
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
          className="absolute right-3 top-[calc(6rem+env(safe-area-inset-top))] z-20 grid h-11 w-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm hover:bg-black/70"
          data-testid="clip-sound"
        >
          <SwapIcon on={sound} onIcon={<SoundOnIcon className="h-[18px] w-[18px]" />} offIcon={<SoundOffIcon className="h-[18px] w-[18px]" />} />
        </button>
      ) : null}
      {active && playing ? null : <PlayMark />}
    </>
  );
}

/** A play sign over a clip that isn't on yet, or was paused with a tap. It is a sign, not a button: the whole card takes the tap. */
function PlayMark() {
  return (
    <span className="pointer-events-none absolute left-1/2 top-1/2 grid h-14 w-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/45 text-white" aria-hidden>
      ▶
    </span>
  );
}

/**
 * The photos and clips of a card, in a row: the one showing fills the card,
 * and a swipe slides to the next or the one before (`dragY` is how far the
 * finger has pulled them). They run one above the other by default, or side
 * by side with `axis="x"`, where the card itself sits in a feed that scrolls
 * up and down. Only the one showing and its neighbours are on the page.
 */
export function SwipeMedia({
  items,
  index,
  active,
  onBroken,
  dragY = 0,
  dragging = false,
  tap = 0,
  axis = "y",
}: {
  items: MediaItem[];
  index: number;
  active: boolean;
  onBroken: (i: number) => void;
  /** Pixels the photos are pulled up (negative) or down by a drag in progress. */
  dragY?: number;
  dragging?: boolean;
  /** Counts taps on the card; each new one pauses or plays the clip that is showing. */
  tap?: number;
  /** y: one above the other, moved by a swipe up or down. x: side by side, moved by a swipe left or right. */
  axis?: "x" | "y";
}) {
  const current = items[index];
  if (!current) return null;
  return (
    <div className="absolute inset-0 overflow-hidden bg-board" data-testid="swipe-media" data-kind={current.kind} data-index={index}>
      {items.map((item, i) =>
        Math.abs(i - index) > 1 ? null : (
          <div
            key={item.kind === "embed" ? item.embedUrl : item.url}
            className="absolute inset-0 overflow-hidden"
            style={{ transform: `translate${axis === "x" ? "X" : "Y"}(calc(${(i - index) * 100}% + ${dragY}px))`, transition: dragging ? "none" : "transform 260ms cubic-bezier(0.2, 0.7, 0.3, 1)" }}
            data-testid="media-slide"
            data-current={i === index ? "" : undefined}
            aria-hidden={i === index ? undefined : true}
          >
            <MediaSlide item={item} active={active && i === index} tap={tap} onBroken={() => onBroken(i)} />
          </div>
        ),
      )}
    </div>
  );
}

/** The marks along the card, one per photo or clip, the current one lit: they run the way the swipe does. */
export function MediaProgress({ count, index, axis = "y" }: { count: number; index: number; axis?: "x" | "y" }) {
  if (count < 2) return null;
  const row = axis === "x";
  return (
    <div
      className={`pointer-events-none absolute z-10 flex gap-1 ${row ? "inset-x-3 top-[calc(3.75rem+env(safe-area-inset-top))]" : "right-1.5 top-1/2 -translate-y-1/2 flex-col"}`}
      aria-hidden
      data-testid="media-progress"
    >
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={`rounded-full ${row ? "h-1 flex-1" : "h-5 w-1"} ${i === index ? "bg-white" : "bg-white/40"}`} />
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
