"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { alignBoard, flapSequence } from "@/lib/flaps";
import { usePageTitle } from "@/lib/title";
import { JoinGate, JoinPass } from "./join";
import { Spinner } from "./ui";
import { Welcome } from "./welcome";

/** Names the browser tab from a page that isn't drawn in the browser itself (the 404 page). */
export function PageTitle({ parts }: { parts: (string | null | undefined)[] }) {
  usePageTitle(...parts);
  return null;
}

/** Split-flap text: one tile per character, for the departure-board look. */
export function Flaps({ text, className = "", size = "md" }: { text: string; className?: string; size?: "md" | "sm" }) {
  const shown = useFlapBoard(text.toUpperCase());
  return (
    <span className={`inline-flex flex-wrap ${className}`}>
      <span className="sr-only">{text}</span>
      {shown.map((tile, i) => (
        <span key={i} className={size === "sm" ? "flap flap-sm" : "flap"} aria-hidden data-testid="flap">
          {tile.ch === " " ? " " : tile.ch}
          {/* The top half of the previous character falling away, replayed on every turn. */}
          {tile.turn ? <span key={tile.turn} className="flap-leaf" /> : null}
        </span>
      ))}
    </span>
  );
}

const STEP_MS = 55;
const STAGGER_MS = 32;

/**
 * Runs a split-flap board: on first show every tile turns from blank to its
 * letter, and when the text changes only the tiles that differ turn. One
 * animation-frame loop drives all tiles; reduced motion shows the text at once.
 */
function useFlapBoard(target: string): { ch: string; turn: number }[] {
  const [tiles, setTiles] = useState(() => [...target].map(() => ({ ch: " ", turn: 0 })));
  const current = useRef<string[]>([...target].map(() => " "));
  useEffect(() => {
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // A background tab gets no animation frames, so a board there would sit blank: show the text at once.
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    const [from, to] = alignBoard(current.current.join(""), target);
    // A shorter text turns its spare tiles to blank and then drops them, so no row of empty tiles is left behind.
    const settle = () => {
      current.current = [...target];
      setTiles([...target].map((ch) => ({ ch, turn: 0 })));
    };
    if (reduce || hidden) {
      settle();
      return;
    }
    const plans = [...to].map((ch, i) => (from[i] === ch ? [ch] : flapSequence(from[i]!, ch)));
    let frame = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const elapsed = now - started;
      let done = true;
      const next = plans.map((seq, i) => {
        if (seq.length === 1 && seq[0] === from[i]) return { ch: seq[0]!, turn: 0 };
        const step = Math.floor((elapsed - i * STAGGER_MS) / STEP_MS);
        if (step < seq.length - 1) done = false;
        if (step < 0) return { ch: from[i]!, turn: 0 };
        const k = Math.min(step, seq.length - 1);
        return { ch: seq[k]!, turn: k + 1 };
      });
      if (!done) {
        current.current = next.map((t) => t.ch);
        setTiles(next);
        frame = requestAnimationFrame(tick);
        return;
      }
      // Landed: keep the last turn playing on the tiles that stay, and let go of the spare ones.
      current.current = [...target];
      setTiles(next.slice(0, target.length));
    };
    frame = requestAnimationFrame(tick);
    // If frames stop (the tab goes to the background mid-turn), land on the text anyway.
    const longest = Math.max(0, ...plans.map((seq, i) => i * STAGGER_MS + seq.length * STEP_MS));
    const safety = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      settle();
    }, longest + 400);
    // If interrupted, the next run turns on from whatever the tiles show now.
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(safety);
    };
  }, [target]);
  return tiles;
}

/**
 * Departure-board header at the top of each screen. Compact: one row for the
 * split-flap title and its actions, one for the stats.
 */
export function BoardHeader({
  eyebrow,
  title,
  doc,
  badges,
  meta,
  actions,
  below,
  backdrop,
  width = "max-w-6xl",
}: {
  eyebrow: string;
  title: string;
  /** The browser tab's words, when the board's title alone doesn't say which page and trip this is. */
  doc?: string | (string | null | undefined)[];
  /** Match the page's content width so the header lines up with it. */
  width?: string;
  /** Small tags beside the title, e.g. "current". */
  badges?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** A full-width strip under the header, e.g. the route timeline. */
  below?: ReactNode;
  /** Laid behind the title and stats, e.g. the trip's city photos; a navy wash keeps the lettering readable. */
  backdrop?: ReactNode;
}) {
  usePageTitle(...(Array.isArray(doc) ? doc : [doc ?? title]));
  return (
    <div className={`hud-board bg-board text-amber-soft ${backdrop ? "relative overflow-hidden" : ""}`}>
      {backdrop ? (
        <>
          <div className="absolute inset-0" aria-hidden>
            {backdrop}
          </div>
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-board via-board/80 to-board/40" aria-hidden />
        </>
      ) : null}
      <div className={`mx-auto ${width} px-4 py-3 sm:px-6 ${backdrop ? "relative" : ""}`}>
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <div className="hud-eyebrow font-mono text-[10px] uppercase tracking-[0.25em] text-amber-soft/70">{eyebrow}</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
              {/* Written in from the left behind a soft mask, like a new line on a departure board. */}
              <h1 className="mask-reveal text-xl sm:text-2xl">
                <Flaps text={title} />
              </h1>
              {badges}
            </div>
          </div>
          {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
        </div>
        {meta ? <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 font-mono text-xs">{meta}</div> : null}
      </div>
      {below}
    </div>
  );
}

/** A label and value on the board. Text and numbers turn like flaps when they change. */
export function BoardStat({
  label,
  value,
  hint,
  className = "",
}: {
  label: string;
  value: ReactNode;
  /** What the figure means, for a label too short to say it. */
  hint?: string;
  className?: string;
}) {
  return (
    <div className={`flex items-baseline gap-1.5 ${className}`} title={hint}>
      <span className="text-[10px] uppercase tracking-[0.18em] text-amber-soft/70">{label}</span>
      <span className="text-amber">{typeof value === "string" || typeof value === "number" ? <Flaps text={String(value)} size="sm" /> : value}</span>
    </div>
  );
}

/**
 * Renders children only when signed in. Signed out, the home page shows the whole welcome with the boarding pass on
 * it; any other page says where its link goes and lets the person in right there (`compact`: just the pass, for a page
 * that already says what it is, like an invite).
 */
export function RequireAuth({ children, compact = false, lead }: { children: ReactNode; compact?: boolean; lead?: ReactNode }) {
  const { status } = useAuth();
  const path = usePathname();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || status === "loading") {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10">
        <Spinner />
      </div>
    );
  }
  if (status === "signedOut") {
    if (compact) return <JoinPass lead={lead} demo={false} />;
    return path === "/" ? (
      <Welcome>
        <JoinPass starts />
      </Welcome>
    ) : (
      <JoinGate />
    );
  }
  return <>{children}</>;
}
