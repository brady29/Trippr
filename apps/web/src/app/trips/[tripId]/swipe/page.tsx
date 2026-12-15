"use client";

import { hasRole, type ActivityPage, type LibraryActivity, type MediaItem, type RouteView } from "@gadaboo/contracts";
import { isFixedDate, shortDate, whenLabel } from "@gadaboo/rules";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { GroupTaste } from "@/components/group-taste";
import { DownIcon, StarIcon, ThumbDownIcon, ThumbUpIcon, UndoIcon, XIcon } from "@/components/icons";
import { Flaps, RequireAuth } from "@/components/shell";
import { MediaCredit, MediaProgress, SwipeMedia } from "@/components/swipe-media";
import { Button, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useDialogFocus } from "@/lib/focus";
import { dragMedia, loadMedia, swipeMedia, useMedia } from "@/lib/media";
import { usePlanToggle, useRoute, useTrip, useVote } from "@/lib/queries";
import { usePageTitle } from "@/lib/title";

type Dir = "yes" | "no" | "must" | "skip";
interface Done {
  card: LibraryActivity;
  dir: Dir;
  /** The stop it was planned at by "must do", to undo. */
  plannedAt?: string;
}

/** A card fills the whole screen. */
const CARD = "absolute inset-0 overflow-hidden bg-board";
/** Room at the bottom of a card for the vote buttons laid over it. */
const UNDER = "pb-[calc(7.75rem+env(safe-area-inset-bottom))]";
/** The word under a vote button: icons alone left people guessing what the star and the arrow do. */
const CAPTION = "text-[10px] font-semibold uppercase tracking-[0.12em] text-white/90 [text-shadow:0_1px_2px_rgb(0_0_0/0.9)]";
const VOTE = "pointer-events-none flex w-14 flex-col items-center gap-1";
/** A round button laid over the card. */
const ROUND = "pointer-events-auto grid shrink-0 place-items-center rounded-full backdrop-blur-sm transition disabled:cursor-not-allowed disabled:opacity-40";
const ROUND_DARK = `${ROUND} bg-black/55 text-white ring-1 ring-white/25 hover:bg-black/70`;

const DIR_VALUE: Record<Dir, -1 | 0 | 1> = { yes: 1, must: 1, no: -1, skip: 0 };
const PRICE: Record<string, string> = { free: "Free", $: "$", $$: "$$", $$$: "$$$" };
const BEST: Record<string, string> = { morning: "Best in the morning", afternoon: "Best in the afternoon", evening: "Best in the evening", night: "Best at night", any: "Good any time" };

/** Fetches the next ideas this member hasn't voted on in one city, leaving out ones already on screen this session. */
async function fetchDeck(tripId: string, city: string | null, seen: Set<string>): Promise<LibraryActivity[]> {
  const qs = new URLSearchParams({ unvoted: "true", limit: "40", sort: "relevance" });
  if (city) qs.set("city", city);
  const page = await api<ActivityPage>(`/trips/${tripId}/activities/page?${qs}`);
  return page.items.filter((a) => !seen.has(a.id));
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs text-white/90">{children}</span>;
}

/**
 * One idea with its photos and clips filling the card, what it is laid over the bottom, and what the group thinks so
 * far. Swipe up or down on the card to move through the photos and clips; tap a clip to pause or play it.
 */
function PhotoCard({
  a,
  media,
  index,
  active,
  onBroken,
  dragY,
  dragging,
  tap,
}: {
  a: LibraryActivity;
  media: MediaItem[];
  index: number;
  active: boolean;
  onBroken: (i: number) => void;
  dragY: number;
  dragging: boolean;
  tap: number;
}) {
  const e = a.enrichment;
  const yes = a.ups ?? Math.max(0, a.votes);
  const no = a.downs ?? 0;
  const item = media[index]!;
  return (
    <div className="relative h-full" data-testid="photo-card">
      <SwipeMedia items={media} index={index} active={active} onBroken={onBroken} dragY={dragY} dragging={dragging} tap={tap} />
      <MediaProgress count={media.length} index={index} />
      <div className="absolute right-3 top-14 z-10 flex max-w-[70%] justify-end">
        <MediaCredit item={item} />
      </div>
      <div className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-5 pt-20 text-white ${UNDER}`}>
        <div className="flex items-baseline justify-between gap-3 text-xs text-white/75">
          <span className="font-mono uppercase tracking-[0.18em]">{a.cityName}</span>
          {a.category ? <span className="capitalize">{a.category.replace(/_/g, " ")}</span> : null}
        </div>
        <h2 className="mt-1 text-2xl font-semibold leading-tight text-balance drop-shadow">{a.title}</h2>
        {isFixedDate(a.when) ? (
          <p className="mt-1 inline-flex items-center gap-1.5 text-sm text-amber">
            <StarIcon className="h-4 w-4" /> {whenLabel(a.when)}
          </p>
        ) : null}
        {e?.summary ? (
          <p className="mt-1.5 line-clamp-3 text-[14px] leading-snug text-white/90">
            {e.summary}
            {e.summaryAi && e.aiLabel ? <span className="ml-1 text-[10px] text-white/60">({e.aiLabel})</span> : null}
          </p>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          {e?.durationMin ? <span className="rounded-full bg-white/15 px-2 py-0.5">About {e.durationMin >= 90 ? `${Math.round(e.durationMin / 60)} h` : `${e.durationMin} min`}</span> : null}
          {e?.priceLevel ? <span className="rounded-full bg-white/15 px-2 py-0.5">{PRICE[e.priceLevel] ?? e.priceLevel}</span> : null}
          {e?.bestTime ? <span className="rounded-full bg-white/15 px-2 py-0.5">{BEST[e.bestTime] ?? e.bestTime}</span> : null}
          {a.tags.slice(0, 3).map((t) => (
            <span key={t} className="rounded-full bg-white/15 px-2 py-0.5">
              #{t}
            </span>
          ))}
        </div>
        <div className="mt-2 flex items-center justify-between text-xs text-white/75">
          <span data-testid="swipe-tally">{yes + no === 0 ? "Nobody has voted yet" : `${yes} yes · ${no} no so far`}</span>
          {a.plannedIn.length ? <span className="text-ok">Planned on {a.plannedIn.length} route{a.plannedIn.length === 1 ? "" : "s"}</span> : null}
        </div>
      </div>
    </div>
  );
}

/** The card waiting behind the top one: its first photo, if it has one, already showing as the top card moves away. */
function PeekCard({ tripId, a }: { tripId: string; a: LibraryActivity }) {
  const media = useMedia(tripId, a.id).data ?? [];
  const first = media.find((m) => m.kind === "image" || m.poster);
  const src = first ? (first.kind === "image" ? first.url : first.poster) : null;
  return (
    <div aria-hidden className={CARD}>
      {src ? <img src={src} alt="" className="h-full w-full object-cover opacity-60" draggable={false} referrerPolicy="no-referrer" /> : null}
    </div>
  );
}

/** An idea with no photos, as a postcard on the dark board: the city, what it is, and what the group thinks so far. */
function Card({ a, stamp }: { a: LibraryActivity; stamp?: string }) {
  const e = a.enrichment;
  const yes = a.ups ?? Math.max(0, a.votes);
  const no = a.downs ?? 0;
  return (
    <div className={`flex h-full flex-col gap-3 overflow-hidden px-5 pt-16 text-white ${UNDER}`}>
      <div className="flex items-start justify-between gap-3">
        <span className="text-lg" aria-hidden>
          <Flaps text={a.cityCode} />
        </span>
        <span className="text-right text-xs text-white/65">
          {a.cityName}
          {a.category ? <span className="block capitalize">{a.category.replace(/_/g, " ")}</span> : null}
        </span>
      </div>
      <h2 className="text-2xl font-semibold leading-tight text-balance">{a.title}</h2>
      {isFixedDate(a.when) ? (
        <p className="inline-flex items-center gap-1.5 text-sm text-mark-glow">
          <StarIcon className="h-4 w-4" /> {whenLabel(a.when)}
        </p>
      ) : null}
      {e?.summary ? (
        <p className="text-[15px] leading-relaxed text-white/85">
          {e.summary}
          {e.summaryAi && e.aiLabel ? <span className="mt-1 block text-[11px] text-white/60">{e.aiLabel}</span> : null}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {e?.durationMin ? <Chip>About {e.durationMin >= 90 ? `${Math.round(e.durationMin / 60)} h` : `${e.durationMin} min`}</Chip> : null}
        {e?.priceLevel ? <Chip>{PRICE[e.priceLevel] ?? e.priceLevel}</Chip> : null}
        {e?.bestTime ? <Chip>{BEST[e.bestTime] ?? e.bestTime}</Chip> : null}
        {e?.indoor != null ? <Chip>{e.indoor ? "Indoors" : "Outdoors"}</Chip> : null}
        {(e?.goodFor ?? []).slice(0, 3).map((g) => (
          <Chip key={g}>Good for {String(g).replace(/_/g, " ")}</Chip>
        ))}
        {a.tags.map((t) => (
          <Chip key={t}>#{t}</Chip>
        ))}
      </div>
      {stamp ? (
        <div className="pointer-events-none mt-auto flex justify-end" aria-hidden>
          <svg viewBox="0 0 120 120" className="h-24 w-24 -rotate-12 text-mark-glow/80">
            <circle cx="60" cy="60" r="54" fill="none" stroke="currentColor" strokeWidth="3" strokeDasharray="5 3" />
            <circle cx="60" cy="60" r="42" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <text x="60" y="56" textAnchor="middle" className="fill-current font-mono text-[15px] font-semibold uppercase tracking-[0.12em]">
              {a.cityName.length > 9 ? a.cityCode : a.cityName}
            </text>
            <text x="60" y="74" textAnchor="middle" className="fill-current font-mono text-[10px] uppercase">
              {stamp}
            </text>
          </svg>
        </div>
      ) : null}
      <div className={`${stamp ? "" : "mt-auto "}flex items-center justify-between border-t border-dashed border-white/25 pt-3 text-xs text-white/75`}>
        <span data-testid="swipe-tally">{yes + no === 0 ? "Nobody has voted yet" : `${yes} yes · ${no} no so far`}</span>
        {a.plannedIn.length ? <span className="text-white">Planned on {a.plannedIn.length} route{a.plannedIn.length === 1 ? "" : "s"}</span> : null}
      </div>
    </div>
  );
}

/** The group's taste charts, how the screen works and the way to the full list, in a panel over the cards. */
function TasteSheet({ tripId, onClose }: { tripId: string; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(panel, onClose);
  return (
    <div className="fixed inset-0 z-[55] flex justify-end" role="dialog" aria-modal="true" aria-label="Group taste" data-testid="taste-sheet">
      <button className="absolute inset-0 bg-black/60" aria-label="Close group taste" onClick={onClose} />
      <div ref={panel} tabIndex={-1} className="relative flex h-full w-full max-w-xl flex-col bg-paper text-ink shadow-2xl focus:outline-none">
        <div className="flex items-center justify-between gap-3 bg-board px-4 py-3 text-amber">
          <h2 className="text-base font-semibold">Group taste</h2>
          <button onClick={onClose} className="rounded p-1.5 hover:bg-board-3" aria-label="Close">
            <XIcon />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
          <GroupTaste tripId={tripId} />
          <div className="space-y-2 rounded-2xl border border-line bg-card p-4 text-sm text-ink-soft">
            <h3 className="text-sm font-semibold text-ink">How it works</h3>
            <p>
              Swipe right for yes, left for no. Swipe up or down for more photos and clips, and tap a clip to pause or play it. The star is a must do: a yes that also plans the
              idea on your route. The arrow skips an idea for now.
            </p>
            <p>Keys: → yes, ← no, ↑ ↓ photos, M must do, S skip, Space pause or play, U undo.</p>
            <Link href={`/trips/${tripId}/library`} className="inline-block font-medium text-sky hover:underline">
              See all ideas
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function Deck({ tripId, route }: { tripId: string; route: RouteView | undefined }) {
  const cities = useMemo(() => {
    const out: { code: string; name: string; stopId: string }[] = [];
    for (const s of route?.stops ?? []) if (!out.some((c) => c.code === s.city.code)) out.push({ code: s.city.code, name: s.city.name, stopId: s.id });
    return out;
  }, [route]);
  const [city, setCity] = useState<string | null>(null);
  const activeCity = city ?? cities[0]?.code ?? null;
  const cityName = cities.find((c) => c.code === activeCity)?.name ?? "every city";
  const [queue, setQueue] = useState<LibraryActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [exhausted, setExhausted] = useState(false);
  const [history, setHistory] = useState<Done[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const vote = useVote();
  const plan = usePlanToggle(route?.route.id ?? "");
  // The demo account is read-only: swiping works, but nothing is sent.
  const demo = useAuth().me?.isDemo === true;
  const canPlan = Boolean(route && hasRole(route.role, "editor"));

  // Only the latest request may fill the deck: switching city mid-load must not mix decks.
  const request = useRef(0);
  const load = useCallback(
    async (reset: boolean) => {
      const mine = ++request.current;
      if (reset) seen.current = new Set();
      setLoading(true);
      setError(null);
      try {
        const more = await fetchDeck(tripId, activeCity, seen.current);
        if (mine !== request.current) return;
        for (const m of more) seen.current.add(m.id);
        setQueue((q) => (reset ? more : [...q, ...more]));
        setExhausted(more.length === 0);
      } catch (e) {
        if (mine === request.current) setError(e);
      } finally {
        if (mine === request.current) setLoading(false);
      }
    },
    [tripId, activeCity],
  );

  useEffect(() => {
    setHistory([]);
    setQueue([]);
    void load(true);
  }, [load]);

  // Keep a few cards ready behind the top one.
  useEffect(() => {
    if (!loading && !exhausted && !error && queue.length > 0 && queue.length < 4) void load(false);
  }, [queue.length, loading, exhausted, error, load]);

  const top = queue[0];

  // The top card's photos and clips; a broken one (a moved file, a blocked site) drops out.
  const qc = useQueryClient();
  const topMedia = useMedia(tripId, top?.id);
  const [broken, setBroken] = useState<Set<number>>(new Set());
  const [mediaIndex, setMediaIndex] = useState(0);
  const media = (topMedia.data ?? []).filter((_, i) => !broken.has(i));
  useEffect(() => {
    setBroken(new Set());
    setMediaIndex(0);
  }, [top?.id]);
  const shownIndex = Math.min(mediaIndex, Math.max(0, media.length - 1));
  // Fetch the next few cards' media now (one request), and warm their first photos, so they appear at once.
  const upcoming = queue.slice(1, 6).map((a) => a.id).join(",");
  useEffect(() => {
    for (const id of upcoming ? upcoming.split(",") : []) {
      void qc
        .fetchQuery({ queryKey: ["media", tripId, id], queryFn: () => loadMedia(tripId, id), staleTime: 60 * 60 * 1000 })
        .then((items) => {
          const first = items.find((m) => m.kind === "image");
          if (first && first.kind === "image") new Image().src = first.url;
        })
        .catch(() => {});
    }
  }, [upcoming, tripId, qc]);

  const stampFor = (code: string) => {
    const stop = route?.stops.find((s) => s.city.code === code);
    return stop ? `${shortDate(stop.arrive)}–${shortDate(stop.depart).replace(/^[A-Za-z]+ /, (m) => (shortDate(stop.arrive).startsWith(m) ? "" : m))}` : undefined;
  };
  const commit = useCallback(
    (dir: Dir) => {
      if (!top) return;
      const done: Done = { card: top, dir };
      if (dir !== "skip" && !demo) vote.mutate({ activityId: top.id, value: DIR_VALUE[dir] });
      if (dir === "must" && canPlan && !demo) {
        const stop = route?.stops.find((s) => s.city.code === top.cityCode);
        if (stop && !stop.planned.some((p) => p.id === top.id)) {
          plan.mutate({ stopId: stop.id, activityId: top.id, planned: true, title: top.title });
          done.plannedAt = stop.id;
        }
      }
      const others = (top.ups ?? 0) + (top.downs ?? 0);
      setSaid(
        dir === "skip"
          ? `Skipped ${top.title}`
          : `${dir === "no" ? "No" : dir === "must" ? "Must do" : "Yes"} to ${top.title}${done.plannedAt ? ", planned in " + top.cityName : ""}${others ? `. ${top.ups ?? 0} yes and ${top.downs ?? 0} no from the others` : ""}`,
      );
      setHistory((h) => [...h, done].slice(-30));
      setQueue((q) => q.slice(1));
    },
    [top, vote, plan, canPlan, route, demo],
  );

  const undo = useCallback(() => {
    const last = history.at(-1);
    if (!last) return;
    if (last.dir !== "skip" && !demo) vote.mutate({ activityId: last.card.id, value: last.card.myVote });
    if (last.plannedAt) plan.mutate({ stopId: last.plannedAt, activityId: last.card.id, planned: false, title: last.card.title });
    setHistory((h) => h.slice(0, -1));
    setQueue((q) => [last.card, ...q]);
    setSaid(`Undone: ${last.card.title} is back`);
  }, [history, vote, plan, demo]);

  // Keyboard: left and right to vote, up and down through the photos, M must do, S skip, Space to pause or play a clip, U or Backspace to undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sheet) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      // Left and right vote, as a sideways swipe does; up and down move through the photos and clips, as a swipe up or down does.
      const map: Record<string, Dir> = { ArrowRight: "yes", ArrowLeft: "no", m: "must", M: "must", s: "skip", S: "skip" };
      if (map[e.key]) {
        e.preventDefault();
        fling(map[e.key]!);
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && media.length) {
        e.preventDefault();
        setMediaIndex(Math.min(media.length - 1, Math.max(0, shownIndex + (e.key === "ArrowDown" ? 1 : -1))));
      } else if (e.key === " " && media.length) {
        e.preventDefault();
        setTap((n) => n + 1);
      } else if (e.key === "u" || e.key === "U" || e.key === "Backspace") {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Dragging the top card. A drag picks its direction once and keeps it: sideways moves the card (a vote), up or
  // down moves the photos inside it. A touch that doesn't move is a tap, which pauses or plays a clip.
  const cardRef = useRef<HTMLDivElement>(null);
  const deckRef = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState(false);

  // This screen takes the whole display, so the page behind it must not move: it can't scroll or bounce while this
  // is up. A browser that still tries to scroll under a finger (some phones do, whatever the styles say) is told not
  // to on every move, so a swipe up or down always reaches the photos.
  useEffect(() => {
    const root = document.documentElement;
    const before = { overflow: root.style.overflow, overscroll: root.style.overscrollBehavior };
    root.style.overflow = "hidden";
    root.style.overscrollBehavior = "none";
    const deck = deckRef.current;
    const hold = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    deck?.addEventListener("touchmove", hold, { passive: false });
    return () => {
      root.style.overflow = before.overflow;
      root.style.overscrollBehavior = before.overscroll;
      deck?.removeEventListener("touchmove", hold);
    };
  }, []);

  const [drag, setDrag] = useState<{ x: number; y: number; axis: "x" | "y" | null } | null>(null);
  const [leaving, setLeaving] = useState<Dir | null>(null);
  const [tap, setTap] = useState(0);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  const fling = (dir: Dir) => {
    if (!top || leaving) return;
    if (reduce) return commit(dir);
    setLeaving(dir);
    window.setTimeout(() => {
      commit(dir);
      setLeaving(null);
      setDrag(null);
    }, 220);
  };

  const onDown = (e: ReactPointerEvent) => {
    if (leaving) return;
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({ x: 0, y: 0, axis: null });
  };
  const onMove = (e: ReactPointerEvent) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    const x = e.clientX - start.current.x;
    const y = e.clientY - start.current.y;
    setDrag((d) => ({ x, y, axis: d?.axis ?? (Math.max(Math.abs(x), Math.abs(y)) < 8 ? null : Math.abs(x) >= Math.abs(y) ? "x" : "y") }));
  };
  const onUp = () => {
    if (!start.current || !drag) return;
    start.current = null;
    setDrag(null);
    if (drag.axis === null) return setTap((n) => n + 1);
    if (drag.axis === "y") return setMediaIndex(swipeMedia(shownIndex, media.length, drag.y, cardRef.current?.offsetHeight ?? 480));
    const w = cardRef.current?.offsetWidth ?? 320;
    if (drag.x > w * 0.35) return fling("yes");
    if (drag.x < -w * 0.35) return fling("no");
  };

  // The card itself only moves sideways under a finger; the buttons still send it up (must do) or down (skip).
  const offset = leaving
    ? { x: leaving === "yes" ? 900 : leaving === "no" ? -900 : 0, y: leaving === "must" ? -900 : leaving === "skip" ? 900 : 0 }
    : { x: drag?.axis === "x" ? drag.x : 0, y: 0 };
  const mediaDrag = drag?.axis === "y" ? dragMedia(shownIndex, media.length, drag.y) : 0;
  const w = cardRef.current?.offsetWidth ?? 320;
  const yesFade = Math.max(0, Math.min(1, offset.x / (w * 0.35)));
  const noFade = Math.max(0, Math.min(1, -offset.x / (w * 0.35)));
  const mustFade = leaving === "must" ? 1 : 0;

  const next = (() => {
    const i = cities.findIndex((c) => c.code === activeCity);
    return cities[i + 1];
  })();

  // Over everything else on the page, the menu included: a full-screen view like a stories or reels player.
  return createPortal(
    <div className="fixed inset-0 z-50 h-dvh select-none overflow-hidden overscroll-none bg-black text-white" data-testid="taste-screen">
      <h1 className="sr-only">Gadaboo Taste</h1>
      {/* The whole screen on a phone; a tall column in the middle of a wide one. */}
      <main aria-label="Gadaboo Taste" className="relative mx-auto h-full w-full overflow-hidden sm:my-3 sm:h-[calc(100%-1.5rem)] sm:max-w-[30rem] sm:rounded-2xl">
        <div ref={deckRef} className="absolute inset-0 touch-none bg-board" data-testid="swipe-deck">
          {error ? (
            <div className="absolute inset-x-5 top-20 rounded-2xl bg-card p-4 text-ink">
              <ErrorNote error={error} />
            </div>
          ) : null}
          {!top && loading ? (
            <div className="grid h-full place-items-center">
              <div className="rounded-2xl bg-card px-5 py-4 text-ink">
                <Spinner label="Shuffling ideas" />
              </div>
            </div>
          ) : null}
          {!top && !loading && !error ? (
            <div className="grid h-full place-items-center p-6" data-testid="swipe-done">
              <div className="space-y-3 rounded-3xl bg-card p-6 text-center text-ink">
                {!cities.length ? (
                  <>
                    <p className="text-lg font-semibold">No stops yet</p>
                    <p className="text-sm text-ink-soft">Add a city to your route and I&apos;ll bring its ideas here for you to swipe on.</p>
                  </>
                ) : history.length === 0 ? (
                  <>
                    <p className="text-lg font-semibold">No ideas in {cityName} yet</p>
                    <p className="text-sm text-ink-soft">Share a TikTok or any link to the trip&apos;s Inbox, or add an idea on Activities, and I&apos;ll put it here for your group to vote on.</p>
                  </>
                ) : (
                  <>
                    <p className="text-lg font-semibold">That&apos;s every idea in {cityName}</p>
                    <p className="text-sm text-ink-soft">See where your group agrees, or move on to the next city.</p>
                  </>
                )}
                <div className="flex flex-wrap justify-center gap-2">
                  {next ? (
                    <Button variant="primary" onClick={() => setCity(next.code)}>
                      Next: {next.name}
                    </Button>
                  ) : null}
                  <Button variant="secondary" onClick={() => setSheet(true)}>
                    Group taste
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
          {/* The next card waits behind the top one. */}
          {queue.slice(1, 2).map((a) => (
            <PeekCard key={a.id} tripId={tripId} a={a} />
          ))}
          {top ? (
            <div
              ref={cardRef}
              key={top.id}
              data-testid="swipe-card"
              data-id={top.id}
              className={`${CARD} z-10 cursor-grab touch-none active:cursor-grabbing`}
              style={{
                transform: `translate(${offset.x}px, ${offset.y}px) rotate(${offset.x / 22}deg)`,
                transition: drag?.axis === "x" && !leaving ? "none" : "transform 220ms cubic-bezier(.2,.7,.3,1)",
              }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={() => {
                start.current = null;
                setDrag(null);
              }}
            >
              {media.length ? (
                <PhotoCard
                  a={top}
                  media={media}
                  index={shownIndex}
                  active={!leaving}
                  dragY={mediaDrag}
                  dragging={drag?.axis === "y"}
                  tap={tap}
                  onBroken={(i) => setBroken((b) => new Set(b).add((topMedia.data ?? []).indexOf(media[i]!)))}
                />
              ) : (
                <Card a={top} stamp={stampFor(top.cityCode)} />
              )}
              <span className="pointer-events-none absolute left-5 top-28 z-20 -rotate-12 rounded-lg border-4 border-ok bg-black/30 px-3 py-1 text-2xl font-black tracking-widest text-ok" style={{ opacity: yesFade }} aria-hidden>
                YES
              </span>
              <span className="pointer-events-none absolute right-5 top-28 z-20 rotate-12 rounded-lg border-4 border-err bg-black/30 px-3 py-1 text-2xl font-black tracking-widest text-err" style={{ opacity: noFade }} aria-hidden>
                NOPE
              </span>
              <span className="pointer-events-none absolute inset-x-0 top-1/2 z-20 mx-auto w-max rounded-lg border-4 border-mark-glow bg-black/60 px-3 py-1 text-xl font-black tracking-widest text-white" style={{ opacity: mustFade }} aria-hidden>
                MUST DO
              </span>
            </div>
          ) : null}
        </div>

        {/* Laid over the top of the card: the way out, the cities, and the group's taste. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-2 pb-5 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <Link href={`/trips/${tripId}`} aria-label="Close Gadaboo Taste" className={`${ROUND_DARK} h-9 w-9`} data-testid="taste-close">
            <XIcon className="h-5 w-5" />
          </Link>
          {cities.length ? (
            <div className="pointer-events-auto flex min-w-0 flex-1 touch-pan-x gap-1.5 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="City">
              {cities.map((c) => (
                <button
                  key={c.code}
                  role="tab"
                  aria-selected={c.code === activeCity}
                  onClick={() => setCity(c.code)}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ${c.code === activeCity ? "bg-white text-black" : "bg-black/55 text-white ring-1 ring-white/25 backdrop-blur-sm hover:bg-black/70"}`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          ) : (
            <span className="flex-1" />
          )}
          <button
            type="button"
            onClick={() => setSheet(true)}
            aria-haspopup="dialog"
            className="pointer-events-auto shrink-0 rounded-full bg-black/55 px-3 py-1.5 text-xs font-medium text-white ring-1 ring-white/25 backdrop-blur-sm hover:bg-black/70"
            data-testid="taste-open"
          >
            Group taste
          </button>
        </div>

        {/* Laid over the bottom: what the last swipe did, and the votes as buttons. Between the buttons the card still takes the swipe. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 space-y-1.5 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <p className="mx-auto min-h-4 max-w-full truncate text-center text-[11px] text-white/85 [text-shadow:0_1px_2px_rgb(0_0_0/0.9)]" role="status" aria-live="polite" data-testid="swipe-status">
            {said}
          </p>
          <div className="flex items-end justify-center gap-1.5" role="group" aria-label="Vote">
            <span className={VOTE}>
              <button type="button" onClick={undo} disabled={!history.length} aria-label="Undo the last swipe" title="Undo (U)" className={`${ROUND_DARK} h-11 w-11`}>
                <UndoIcon />
              </button>
              <span className={CAPTION} aria-hidden>
                Undo
              </span>
            </span>
            <span className={VOTE}>
              <button type="button" onClick={() => fling("no")} disabled={!top} aria-label="No" title="No (left arrow)" className={`${ROUND} h-14 w-14 bg-white text-err shadow-lg hover:bg-white/90`}>
                <ThumbDownIcon className="h-6 w-6" />
              </button>
              <span className={CAPTION} aria-hidden>
                No
              </span>
            </span>
            <span className={VOTE}>
              <button
                type="button"
                onClick={() => fling("must")}
                disabled={!top}
                aria-label={canPlan ? "Must do: yes, and plan it" : "Must do"}
                title={canPlan ? "Must do: a yes that also plans it (M)" : "Must do (M)"}
                className={`${ROUND_DARK} h-12 w-12`}
              >
                <StarIcon className="h-6 w-6 text-mark-glow" />
              </button>
              <span className={CAPTION} aria-hidden>
                Must do
              </span>
            </span>
            <span className={VOTE}>
              <button type="button" onClick={() => fling("yes")} disabled={!top} aria-label="Yes" title="Yes (right arrow)" className={`${ROUND} h-14 w-14 bg-accent text-on-accent shadow-lg hover:bg-accent-hover`}>
                <ThumbUpIcon className="h-6 w-6" />
              </button>
              <span className={CAPTION} aria-hidden>
                Yes
              </span>
            </span>
            <span className={VOTE}>
              <button type="button" onClick={() => fling("skip")} disabled={!top} aria-label="Skip for now" title="Skip for now (S)" className={`${ROUND_DARK} h-11 w-11`}>
                <DownIcon />
              </button>
              <span className={CAPTION} aria-hidden>
                Later
              </span>
            </span>
          </div>
        </div>
      </main>
      {sheet ? <TasteSheet tripId={tripId} onClose={() => setSheet(false)} /> : null}
    </div>,
    document.body,
  );
}

function SwipeScreen({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  usePageTitle("Gadaboo Taste", trip.data?.trip.name);
  const routeId = trip.data?.routes.find((r) => r.isCurrent)?.id ?? trip.data?.routes[0]?.id ?? "";
  const route = useRoute(routeId);
  if (trip.error) {
    return (
      <div className="p-6">
        <ErrorNote error={trip.error} />
      </div>
    );
  }
  return trip.data && (!routeId || route.data) ? (
    <Deck tripId={tripId} route={route.data} />
  ) : (
    <div className="p-6">
      <Spinner />
    </div>
  );
}

export default function SwipePage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <SwipeScreen tripId={tripId} />
    </RequireAuth>
  );
}
