"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { alignBoard, flapSequence } from "@/lib/flaps";
import { usePageTitle } from "@/lib/title";
import { ClerkSignIn } from "@/lib/clerk";
import { Button, Input, Spinner } from "./ui";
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
}) {
  usePageTitle(...(Array.isArray(doc) ? doc : [doc ?? title]));
  return (
    <div className="hud-board bg-board text-amber-soft">
      <div className={`mx-auto ${width} px-4 py-3 sm:px-6`}>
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

function SignInPanel({ compact = false }: { compact?: boolean }) {
  const { config, clerkEnabled, signInDev, signInDemo } = useAuth();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "I couldn't sign you in. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const card = (
    <div className="ticket overflow-hidden shadow-[0_24px_60px_-28px_rgb(0_0_0/0.6),0_0_0_1px_color-mix(in_srgb,var(--color-glow)_22%,transparent),0_0_40px_-18px_var(--color-glow)]">
      <div className="flex items-center justify-between border-b-2 border-dashed border-line px-6 py-3">
        <span className="hud-eyebrow font-mono text-[11px] uppercase tracking-[0.25em] text-ink-soft">Boarding pass</span>
        <span className="font-mono text-[11px] uppercase tracking-[0.25em] text-ink-faint">Gate · Sign in</span>
      </div>
      <div className="space-y-4 px-6 py-5">
        {clerkEnabled ? (
          <ClerkSignIn>
            <Button variant="primary" className="w-full">
              Sign in
            </Button>
          </ClerkSignIn>
        ) : null}
        {config?.devLogin ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void run(() => signInDev(name.trim()));
            }}
          >
            <label htmlFor="dev-name" className="block text-xs font-medium uppercase tracking-wide text-ink-soft">
              Your name (local sign-in)
            </label>
            <div className="flex gap-2">
              <Input id="dev-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your first name" autoComplete="name" />
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
                Sign in
              </Button>
            </div>
          </form>
        ) : null}
        {config?.demo && !compact ? (
          <Button className="w-full" disabled={busy} onClick={() => void run(signInDemo)}>
            Look around the demo (read-only)
          </Button>
        ) : null}
        {config && !config.devLogin && !config.demo && !clerkEnabled ? (
          <p className="text-sm text-ink-soft">Signing in isn&apos;t set up here yet.</p>
        ) : null}
        {!config ? <Spinner label="Connecting" /> : null}
        {error ? <p className="text-sm text-err">{error}</p> : null}
      </div>
    </div>
  );
  // On a page that already says what it is (an invite), just the sign-in card; elsewhere the full welcome.
  return compact ? card : <Welcome>{card}</Welcome>;
}

/** Renders children only when signed in; otherwise the sign-in panel (just the card with `compact`). */
export function RequireAuth({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const { status } = useAuth();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || status === "loading") {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10">
        <Spinner />
      </div>
    );
  }
  if (status === "signedOut") return <SignInPanel compact={compact} />;
  return <>{children}</>;
}
