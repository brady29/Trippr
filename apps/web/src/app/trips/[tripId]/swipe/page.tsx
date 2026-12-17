"use client";

import { DietFlags } from "@/components/taste-quiz";
import { hasRole, type ActivityPage, type LibraryActivity, type MediaItem, type RouteView } from "@gadaboo/contracts";
import { isFixedDate, shortDate, whenLabel } from "@gadaboo/rules";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { GroupTaste } from "@/components/group-taste";
import { StarIcon, XIcon } from "@/components/icons";
import { Flaps, RequireAuth } from "@/components/shell";
import { MediaCredit, MediaProgress, SwipeMedia } from "@/components/swipe-media";
import { Button, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useDialogFocus } from "@/lib/focus";
import { dragMedia, swipeMedia, useMedia } from "@/lib/media";
import { usePlanToggle, useRoute, useTrip, useVote } from "@/lib/queries";
import { resumeOffset, tally, toggleVote, type Vote } from "@/lib/taste-feed";
import { usePageTitle } from "@/lib/title";

/** Room at the bottom of a card for the status line laid over it. */
const UNDER = "pb-[calc(2.75rem+env(safe-area-inset-bottom))]";
/** Room down the left of a card for the votes laid over it. */
const GUTTER = "pl-[4.25rem]";
/** A round button laid over the card. */
const ROUND = "pointer-events-auto grid shrink-0 place-items-center rounded-full backdrop-blur-sm transition disabled:cursor-not-allowed disabled:opacity-40";
const ROUND_DARK = `${ROUND} bg-black/55 text-white ring-1 ring-white/25 hover:bg-black/70`;
const PILL = "pointer-events-auto shrink-0 rounded-full px-3 py-1.5 text-xs font-medium";
const PILL_OFF = `${PILL} bg-black/55 text-white ring-1 ring-white/25 backdrop-blur-sm hover:bg-black/70`;
const PILL_ON = `${PILL} bg-white text-black`;

const PAGE = 30;
/** Cards this far from the one showing load their photos, so they are ready when scrolled to. */
const NEAR = 2;
const PRICE: Record<string, string> = { free: "Free", $: "$", $$: "$$", $$$: "$$$" };
const BEST: Record<string, string> = { morning: "Best in the morning", afternoon: "Best in the afternoon", evening: "Best in the evening", night: "Best at night", any: "Good any time" };

/** Ideas this member hasn't voted on yet, across the whole trip or in one city. */
function fetchPage(tripId: string, city: string | null, offset: number): Promise<ActivityPage> {
  const qs = new URLSearchParams({ unvoted: "true", limit: String(PAGE), offset: String(offset), sort: "relevance" });
  if (city) qs.set("city", city);
  return api<ActivityPage>(`/trips/${tripId}/activities/page?${qs}`);
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs text-white/90">{children}</span>;
}

function TallyLine({ ups, downs, planned }: { ups: number; downs: number; planned: number }) {
  return (
    <>
      <span data-testid="taste-tally">{ups + downs === 0 ? "Nobody has voted yet" : `${ups} up · ${downs} down`}</span>
      {planned ? <span className="text-ok">Planned on {planned} route{planned === 1 ? "" : "s"}</span> : null}
    </>
  );
}

/** An arrow like a forum's vote button: an outline until it is your vote, then filled. */
function VoteArrow({ down, on }: { down?: boolean; on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`h-6 w-6 ${down ? "rotate-180" : ""}`} aria-hidden>
      <path d="M12 3.5 3.5 12.5H8.5V20.5H15.5V12.5H20.5Z" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The votes laid down the left of a card: up, the score, down. Pressing your own vote again takes it back. The star
 * under them is a must do: an up vote that also plans the idea, and pressed again it comes off the plan.
 */
function VoteRail({
  a,
  mine,
  score,
  ups,
  downs,
  onVote,
  planned,
  onMust,
}: {
  a: LibraryActivity;
  mine: Vote;
  score: number;
  ups: number;
  downs: number;
  onVote: (pressed: 1 | -1) => void;
  planned: boolean;
  onMust: (() => void) | null;
}) {
  const tone = mine === 1 ? "text-accent" : mine === -1 ? "text-sky" : "text-white";
  return (
    <div
      className="absolute left-2 top-1/2 z-20 flex -translate-y-1/2 flex-col items-center rounded-full bg-black/50 px-0.5 py-1 ring-1 ring-white/15 backdrop-blur-sm"
      role="group"
      aria-label={`Votes for ${a.title}`}
      onPointerDown={(e) => e.stopPropagation()}
      data-testid="vote-rail"
    >
      <button
        type="button"
        onClick={() => onVote(1)}
        aria-label="Vote up"
        aria-pressed={mine === 1}
        title="Vote up (A)"
        className={`${ROUND} h-11 w-11 hover:bg-white/10 ${mine === 1 ? "text-accent" : "text-white"}`}
        data-testid="vote-up"
      >
        <VoteArrow on={mine === 1} />
      </button>
      <span className={`min-w-[2.5rem] text-center font-mono text-sm font-semibold tabular-nums ${tone}`}>
        <span aria-hidden data-testid="vote-score">
          {score}
        </span>
        <span className="sr-only">
          Score {score}: {ups} up, {downs} down
        </span>
      </span>
      <button
        type="button"
        onClick={() => onVote(-1)}
        aria-label="Vote down"
        aria-pressed={mine === -1}
        title="Vote down (Z)"
        className={`${ROUND} h-11 w-11 hover:bg-white/10 ${mine === -1 ? "text-sky" : "text-white"}`}
        data-testid="vote-down"
      >
        <VoteArrow down on={mine === -1} />
      </button>
      {onMust ? (
        <>
          <span className="my-1 h-px w-6 bg-white/20" aria-hidden />
          <button
            type="button"
            onClick={onMust}
            aria-label={planned ? "Must do: planned. Take it off the plan" : "Must do: vote up and plan it"}
            aria-pressed={planned}
            title={planned ? "Planned: press to take it off (M)" : "Must do: an up vote that also plans it (M)"}
            className={`${ROUND} h-11 w-11 hover:bg-white/10`}
            data-testid="vote-must"
          >
            <StarIcon className={`h-6 w-6 text-mark-glow ${planned ? "[&_path]:fill-current" : ""}`} />
          </button>
        </>
      ) : null}
    </div>
  );
}

/** What an idea is, laid over the bottom of its photos. */
function PhotoInfo({ a, ups, downs }: { a: LibraryActivity; ups: number; downs: number }) {
  const e = a.enrichment;
  return (
    <div className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/90 via-black/60 to-transparent pr-5 pt-20 text-white ${GUTTER} ${UNDER}`}>
      <div className="flex items-baseline justify-between gap-3 text-xs text-white/75">
        <span className="font-mono uppercase tracking-[0.18em]">{a.cityName}</span>
        {a.category ? <span className="capitalize">{a.category.replace(/_/g, " ")}</span> : null}
      </div>
      <h2 className="mt-1 text-2xl font-semibold leading-tight text-balance drop-shadow">{a.title}</h2>
      <DietFlags idea={{ title: a.title, category: a.category, tags: a.tags, text: e?.summary ?? null }} className="mt-1" />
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
        <TallyLine ups={ups} downs={downs} planned={a.plannedIn.length} />
      </div>
    </div>
  );
}

/** An idea with no photos, as a postcard on the dark board: the city, what it is, and what the group thinks so far. */
function Postcard({ a, stamp, ups, downs }: { a: LibraryActivity; stamp?: string; ups: number; downs: number }) {
  const e = a.enrichment;
  return (
    <div className={`flex h-full flex-col gap-3 overflow-hidden pr-5 pt-16 text-white ${GUTTER} ${UNDER}`}>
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
      <DietFlags idea={{ title: a.title, category: a.category, tags: a.tags, text: e?.summary ?? null }} />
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
        <TallyLine ups={ups} downs={downs} planned={a.plannedIn.length} />
      </div>
    </div>
  );
}

/** What the keyboard can do to the card showing: move through its photos, or pause or play its clip. */
interface CardControls {
  step: (by: 1 | -1) => void;
  tap: () => void;
}

/**
 * One idea, the height of the feed. Its photos and clips fill it and move sideways under a finger; up and down
 * belong to the feed, which scrolls on to the next idea. A touch that doesn't move is a tap, which pauses or plays
 * a clip.
 */
function FeedCard({
  tripId,
  a,
  active,
  near,
  mine,
  onVote,
  planned,
  onMust,
  stamp,
  controls,
  onStep,
}: {
  tripId: string;
  a: LibraryActivity;
  active: boolean;
  near: boolean;
  mine: Vote;
  onVote: (pressed: 1 | -1) => void;
  planned: boolean;
  onMust: (() => void) | null;
  stamp?: string;
  controls: MutableRefObject<CardControls | null>;
  /** A mouse dragged up or down moves the feed, as a finger does. */
  onStep: (by: 1 | -1) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const found = useMedia(tripId, near ? a.id : undefined);
  const [broken, setBroken] = useState<Set<number>>(new Set());
  const [index, setIndex] = useState(0);
  const [tap, setTap] = useState(0);
  const all = found.data ?? [];
  const media: MediaItem[] = all.filter((_, i) => !broken.has(i));
  const shown = Math.min(index, Math.max(0, media.length - 1));
  const { score, ups, downs } = tally(a, mine);

  // The keys act on whichever card is showing, and on none while the closing card is.
  useEffect(() => {
    if (!active) return;
    const mine: CardControls = {
      step: (by) => setIndex(Math.min(Math.max(0, media.length - 1), Math.max(0, shown + by))),
      tap: () => setTap((n) => n + 1),
    };
    controls.current = mine;
    return () => {
      if (controls.current === mine) controls.current = null;
    };
  });

  const start = useRef<{ x: number; y: number; id: number; mouse: boolean } | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; axis: "x" | "y" | null } | null>(null);
  const onDown = (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest("a, button")) return;
    const mouse = e.pointerType === "mouse";
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId, mouse };
    if (mouse) (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({ x: 0, y: 0, axis: null });
  };
  const onMove = (e: ReactPointerEvent) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    const x = e.clientX - start.current.x;
    const y = e.clientY - start.current.y;
    setDrag((d) => ({ x, y, axis: d?.axis ?? (Math.max(Math.abs(x), Math.abs(y)) < 8 ? null : Math.abs(x) >= Math.abs(y) ? "x" : "y") }));
  };
  const onUp = () => {
    const s = start.current;
    start.current = null;
    const d = drag;
    setDrag(null);
    if (!s || !d) return;
    if (d.axis === null) return setTap((n) => n + 1);
    if (d.axis === "x") return setIndex(swipeMedia(shown, media.length, d.x, ref.current?.offsetWidth ?? 360));
    if (s.mouse && Math.abs(d.y) > 60) onStep(d.y < 0 ? 1 : -1);
  };
  const dragX = drag?.axis === "x" ? dragMedia(shown, media.length, drag.x, ref.current?.offsetWidth ?? 360) : 0;
  const item = media[shown];

  return (
    <article
      ref={ref}
      className="relative h-full w-full shrink-0 touch-pan-y snap-start snap-always overflow-hidden bg-board"
      aria-label={a.title}
      data-testid="taste-card"
      data-id={a.id}
      data-city={a.cityCode}
      data-active={active ? "" : undefined}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => {
        start.current = null;
        setDrag(null);
      }}
    >
      {near && item ? (
        <>
          <SwipeMedia
            items={media}
            index={shown}
            active={active}
            axis="x"
            dragY={dragX}
            dragging={drag?.axis === "x"}
            tap={tap}
            onBroken={(i) => setBroken((b) => new Set(b).add(all.indexOf(media[i]!)))}
          />
          <MediaProgress count={media.length} index={shown} axis="x" />
          {/* On the left, clear of a clip's sound button on the right. */}
          <div className="absolute left-3 top-[calc(4.5rem+env(safe-area-inset-top))] z-10 flex max-w-[calc(100%-5rem)]">
            <MediaCredit item={item} />
          </div>
          <PhotoInfo a={a} ups={ups} downs={downs} />
        </>
      ) : (
        <Postcard a={a} stamp={stamp} ups={ups} downs={downs} />
      )}
      <VoteRail a={a} mine={mine} score={score} ups={ups} downs={downs} onVote={onVote} planned={planned} onMust={onMust} />
    </article>
  );
}

/** The group's taste charts, how the screen works and the way to the full list, in a panel over the feed. */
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
              Scroll up and down through ideas from the whole trip, or pick a city at the top to see only its ideas. The arrows on the left vote an idea up or down; press your
              vote again to take it back. Swipe sideways for more photos and clips, and tap a clip to pause or play it. The star is a must do: an up vote that also plans the
              idea on your route.
            </p>
            <p>Keys: ↑ ↓ or J K next and last idea, A vote up, Z vote down, ← → photos, M must do, Space pause or play.</p>
            <Link href={`/trips/${tripId}/library`} className="inline-block font-medium text-sky hover:underline">
              See all ideas
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function Feed({ tripId, route }: { tripId: string; route: RouteView | undefined }) {
  const cities = useMemo(() => {
    const out: { code: string; name: string }[] = [];
    for (const s of route?.stops ?? []) if (!out.some((c) => c.code === s.city.code)) out.push({ code: s.city.code, name: s.city.name });
    return out;
  }, [route]);
  /** null is the whole trip, the default; a city code narrows the feed to that city. */
  const [city, setCity] = useState<string | null>(null);
  const cityName = cities.find((c) => c.code === city)?.name;
  const [items, setItems] = useState<LibraryActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [exhausted, setExhausted] = useState(false);
  /** This member's votes as they are on screen, by idea. Kept across filters, so a vote still on its way shows. */
  const [votes, setVotes] = useState<Record<string, Vote>>({});
  const [active, setActive] = useState(0);
  const [said, setSaid] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const seen = useRef(new Set<string>());
  const land = useRef<number | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const feedRef = useRef<HTMLDivElement>(null);
  const controls = useRef<CardControls | null>(null);
  const vote = useVote();
  const plan = usePlanToggle(route?.route.id ?? "");
  // The demo account is read-only: voting works on screen, but nothing is sent.
  const demo = useAuth().me?.isDemo === true;
  const canPlan = Boolean(route && hasRole(route.role, "editor")) && !demo;
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  // Ideas in the feed voted on since they loaded have left the server's list of ones this member hasn't voted on.
  const votesRef = useRef(votes);
  votesRef.current = votes;
  const votedSince = () => (demo ? 0 : [...seen.current].filter((id) => (votesRef.current[id] ?? 0) !== 0).length);

  // Only the latest request may fill the feed: switching city mid-load must not mix feeds.
  const request = useRef(0);
  const load = useCallback(
    async (reset: boolean) => {
      const mine = ++request.current;
      if (reset) seen.current = new Set();
      setLoading(true);
      setError(null);
      try {
        let offset = reset ? 0 : resumeOffset(seen.current.size, votedSince());
        let fresh: LibraryActivity[] = [];
        let end = false;
        // A page can come back holding only ideas already in the feed; then ask for the one after it.
        for (let tries = 0; tries < 5 && !fresh.length && !end; tries++) {
          const page = await fetchPage(tripId, city, offset);
          if (mine !== request.current) return;
          fresh = page.items.filter((a) => !seen.current.has(a.id));
          end = page.nextOffset === null;
          if (page.nextOffset !== null) offset = page.nextOffset;
        }
        for (const a of fresh) seen.current.add(a.id);
        // A new filter starts at its first idea. Ideas that arrive while the closing card is showing take its place:
        // the first of them is shown, where the spinner was.
        if (reset) land.current = 0;
        else if (fresh.length && activeRef.current >= seen.current.size - fresh.length) land.current = seen.current.size - fresh.length;
        setItems((q) => (reset ? fresh : [...q, ...fresh]));
        // Pages that only repeat ideas already shown end the feed too, rather than asking again and again.
        setExhausted(end || !fresh.length);
      } catch (e) {
        if (mine === request.current) setError(e);
      } finally {
        if (mine === request.current) setLoading(false);
      }
    },
    // votedSince reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tripId, city],
  );

  useEffect(() => {
    setItems([]);
    setActive(0);
    setExhausted(false);
    feedRef.current?.scrollTo({ top: 0 });
    void load(true);
  }, [load]);

  // Where the feed should be once new ideas are on the page. A browser keeps a scroller snapped to the card it was
  // on when cards are added above it, which would leave the feed on the closing card; this puts it on the idea meant.
  useLayoutEffect(() => {
    const el = feedRef.current;
    if (land.current === null || !el) return;
    el.scrollTop = land.current * el.clientHeight;
    setActive(land.current);
    land.current = null;
  }, [items]);

  // Keep a few ideas ready below the one showing.
  useEffect(() => {
    if (!loading && !exhausted && !error && items.length > 0 && active >= items.length - 5) void load(false);
  }, [active, items.length, loading, exhausted, error, load]);

  // This screen takes the whole display, so the page behind it must not move; only the feed scrolls.
  useEffect(() => {
    const root = document.documentElement;
    const before = { overflow: root.style.overflow, overscroll: root.style.overscrollBehavior };
    root.style.overflow = "hidden";
    root.style.overscrollBehavior = "none";
    return () => {
      root.style.overflow = before.overflow;
      root.style.overscrollBehavior = before.overscroll;
    };
  }, []);

  const onScroll = () => {
    const el = feedRef.current;
    if (el && el.clientHeight) setActive(Math.round(el.scrollTop / el.clientHeight));
  };
  const goTo = useCallback(
    (i: number) => {
      const el = feedRef.current;
      if (!el) return;
      const last = items.length; // the closing card after the last idea
      el.scrollTo({ top: Math.max(0, Math.min(last, i)) * el.clientHeight, behavior: reduce ? "auto" : "smooth" });
    },
    [items.length, reduce],
  );

  const stopFor = (code: string) => route?.stops.find((s) => s.city.code === code);
  const stampFor = (code: string) => {
    const stop = stopFor(code);
    return stop ? `${shortDate(stop.arrive)}–${shortDate(stop.depart).replace(/^[A-Za-z]+ /, (m) => (shortDate(stop.arrive).startsWith(m) ? "" : m))}` : undefined;
  };
  const isPlanned = (a: LibraryActivity) => Boolean(stopFor(a.cityCode)?.planned.some((p) => p.id === a.id));
  const myVote = (a: LibraryActivity): Vote => votes[a.id] ?? a.myVote;

  // One vote at a time per idea, so two quick presses can't reach the server in the wrong order: while one is on its
  // way, only the latest press waits behind it. If the server refuses, the screen goes back to what it last accepted.
  const sending = useRef(new Map<string, { busy: boolean; next: Vote | null; saved: Vote }>());
  const send = (id: string, value: Vote) => {
    const q = sending.current.get(id)!;
    if (q.busy) {
      q.next = value;
      return;
    }
    q.busy = true;
    vote
      .mutateAsync({ activityId: id, value })
      .then(() => {
        q.saved = value;
      })
      .catch(() => {
        if (q.next === null) setVotes((v) => ({ ...v, [id]: q.saved }));
      })
      .finally(() => {
        q.busy = false;
        const next = q.next;
        q.next = null;
        if (next !== null && next !== q.saved) send(id, next);
      });
  };
  const castVote = (a: LibraryActivity, value: Vote) => {
    setVotes((v) => ({ ...v, [a.id]: value }));
    if (demo) return;
    if (!sending.current.has(a.id)) sending.current.set(a.id, { busy: false, next: null, saved: a.myVote });
    send(a.id, value);
  };
  const onVote = (a: LibraryActivity, pressed: 1 | -1) => {
    const value = toggleVote(myVote(a), pressed);
    castVote(a, value);
    const { ups, downs } = tally(a, value);
    setSaid(value === 0 ? `Took back your vote on ${a.title}` : `Voted ${value === 1 ? "up" : "down"} ${a.title}. ${ups} up, ${downs} down`);
  };
  const onMust = (a: LibraryActivity) => {
    const stop = stopFor(a.cityCode);
    if (!stop) return;
    if (isPlanned(a)) {
      plan.mutate({ stopId: stop.id, activityId: a.id, planned: false, title: a.title });
      setSaid(`Took ${a.title} off the plan in ${a.cityName}`);
      return;
    }
    if (myVote(a) !== 1) castVote(a, 1);
    plan.mutate({ stopId: stop.id, activityId: a.id, planned: true, title: a.title });
    setSaid(`Must do: ${a.title}, planned in ${a.cityName}`);
  };

  // Keyboard: up and down (or J and K) through the ideas, A and Z to vote, left and right through the photos,
  // M must do, Space to pause or play a clip.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sheet || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      // Space on a focused button or link presses it, as it does everywhere else.
      if (e.key === " " && t?.closest("button, a, [role=button]")) return;
      const a = items[active];
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const card = controls.current;
      const act: Record<string, () => void> = {
        ArrowDown: () => goTo(active + 1),
        j: () => goTo(active + 1),
        ArrowUp: () => goTo(active - 1),
        k: () => goTo(active - 1),
        ...(a && card ? { ArrowRight: () => card.step(1), ArrowLeft: () => card.step(-1), " ": () => card.tap() } : {}),
        ...(a ? { a: () => onVote(a, 1), z: () => onVote(a, -1), ...(canPlan ? { m: () => onMust(a) } : {}) } : {}),
      };
      const run = act[key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const nextCity = city ? cities[cities.findIndex((c) => c.code === city) + 1] : undefined;
  const where = cityName ? `in ${cityName}` : "on this trip";

  // Over everything else on the page, the menu included: a full-screen view like a reels player.
  return createPortal(
    <div className="fixed inset-0 z-50 h-dvh select-none overflow-hidden overscroll-none bg-black text-white" data-testid="taste-screen">
      <h1 className="sr-only">Gadaboo Taste</h1>
      {/* The whole screen on a phone; a tall column in the middle of a wide one. */}
      <main aria-label="Gadaboo Taste" className="relative mx-auto h-full w-full overflow-hidden sm:my-3 sm:h-[calc(100%-1.5rem)] sm:max-w-[30rem] sm:rounded-2xl">
        <div
          ref={feedRef}
          onScroll={onScroll}
          className="absolute inset-0 snap-y snap-mandatory overflow-y-auto overscroll-contain bg-board [scrollbar-width:none]"
          aria-label={`Ideas ${where}`}
          data-testid="swipe-deck"
        >
          {items.map((a, i) => (
            <FeedCard
              key={a.id}
              tripId={tripId}
              a={a}
              active={i === active && !sheet}
              near={Math.abs(i - active) <= NEAR}
              mine={myVote(a)}
              onVote={(pressed) => onVote(a, pressed)}
              planned={isPlanned(a)}
              onMust={canPlan && stopFor(a.cityCode) ? () => onMust(a) : null}
              stamp={stampFor(a.cityCode)}
              controls={controls}
              onStep={(by) => goTo(i + by)}
            />
          ))}
          {/* After the last idea: loading more, the end of the feed, or nothing to show yet. */}
          <section className={`relative grid h-full w-full place-items-center p-6 ${items.length ? "snap-start" : ""}`} data-testid={items.length && exhausted ? "swipe-done" : undefined}>
            {error ? (
              <div className="w-full rounded-2xl bg-card p-4 text-ink">
                <ErrorNote error={error} />
              </div>
            ) : loading || !exhausted ? (
              <div className="rounded-2xl bg-card px-5 py-4 text-ink">
                <Spinner label="Finding ideas" />
              </div>
            ) : (
              <div className="space-y-3 rounded-3xl bg-card p-6 text-center text-ink" data-testid={items.length ? undefined : "swipe-empty"}>
                {!cities.length ? (
                  <>
                    <p className="text-lg font-semibold">No stops yet</p>
                    <p className="text-sm text-ink-soft">Add a city to your route and I&apos;ll bring its ideas here for you to vote on.</p>
                  </>
                ) : items.length === 0 ? (
                  <>
                    <p className="text-lg font-semibold">No new ideas {where}</p>
                    <p className="text-sm text-ink-soft">Share a TikTok or any link to the trip&apos;s Inbox, or add an idea on Activities, and I&apos;ll put it here for your group to vote on.</p>
                  </>
                ) : (
                  <>
                    <p className="text-lg font-semibold">That&apos;s every idea {where}</p>
                    <p className="text-sm text-ink-soft">See where your group agrees{nextCity ? ", or move on to the next city" : ""}.</p>
                  </>
                )}
                <div className="flex flex-wrap justify-center gap-2">
                  {nextCity ? (
                    <Button variant="primary" onClick={() => setCity(nextCity.code)}>
                      Next: {nextCity.name}
                    </Button>
                  ) : null}
                  <Button variant="secondary" onClick={() => setSheet(true)}>
                    Group taste
                  </Button>
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Laid over the top of the feed: the way out, the destination filter, and the group's taste. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-2 pb-5 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <Link href={`/trips/${tripId}`} aria-label="Close Gadaboo Taste" className={`${ROUND_DARK} h-9 w-9`} data-testid="taste-close">
            <XIcon className="h-5 w-5" />
          </Link>
          {cities.length > 1 ? (
            <div className="pointer-events-auto flex min-w-0 flex-1 touch-pan-x gap-1.5 overflow-x-auto [scrollbar-width:none]" role="group" aria-label="Filter by destination" data-testid="taste-filter">
              <button type="button" aria-pressed={city === null} onClick={() => setCity(null)} className={city === null ? PILL_ON : PILL_OFF}>
                Whole trip
              </button>
              {cities.map((c) => (
                <button key={c.code} type="button" aria-pressed={c.code === city} onClick={() => setCity(c.code)} className={c.code === city ? PILL_ON : PILL_OFF}>
                  {c.name}
                </button>
              ))}
            </div>
          ) : (
            <span className="flex-1" />
          )}
          <button type="button" onClick={() => setSheet(true)} aria-haspopup="dialog" className={PILL_OFF} data-testid="taste-open">
            Group taste
          </button>
        </div>

        {/* Laid over the bottom: what the last vote did. */}
        <p
          className="pointer-events-none absolute inset-x-0 bottom-0 z-30 mx-auto min-h-4 max-w-full truncate px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center text-[11px] text-white/85 [text-shadow:0_1px_2px_rgb(0_0_0/0.9)]"
          role="status"
          aria-live="polite"
          data-testid="swipe-status"
        >
          {said}
        </p>
      </main>
      {sheet ? <TasteSheet tripId={tripId} onClose={() => setSheet(false)} /> : null}
    </div>,
    document.body,
  );
}

function TasteScreen({ tripId }: { tripId: string }) {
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
    <Feed tripId={tripId} route={route.data} />
  ) : (
    <div className="p-6">
      <Spinner />
    </div>
  );
}

export default function TastePage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <TasteScreen tripId={tripId} />
    </RequireAuth>
  );
}
