"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { ClerkSignIn, ClerkSignUp } from "@/lib/clerk";
import { tripContext } from "@/lib/routes";
import { usePageTitle } from "@/lib/title";
import { BrandMark } from "./brand";
import { PlanATripButton } from "./guest";
import { StartFromLinkButton } from "./seed-start";
import { CardsIcon, InfoIcon, MapIcon, WalletIcon } from "./icons";
import { Button, Input, Spinner } from "./ui";

/** The dashed flight path between From and To on the pass, with a plane at its middle. */
function PassArc({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 24" preserveAspectRatio="none" className={className} aria-hidden>
      <path d="M4 20Q60 -4 116 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A barcode for the pass's stub: fixed bars, drawn, never scanned. */
const BARS = [3, 1, 1, 2, 1, 3, 2, 1, 1, 1, 3, 1, 2, 2, 1, 1, 3, 1, 1, 2, 1, 1, 2, 3, 1, 1, 1, 2, 1, 3, 1, 2, 1, 1, 2, 1, 3, 1, 1, 2];
function Barcode({ className = "" }: { className?: string }) {
  let x = 0;
  const rects = BARS.map((w, i) => {
    const r = i % 2 === 0 ? <rect key={i} x={x} y={0} width={w} height={32} /> : null;
    x += w;
    return r;
  });
  return (
    <svg viewBox={`0 0 ${x} 32`} preserveAspectRatio="none" className={className} fill="currentColor" aria-hidden>
      {rects}
    </svg>
  );
}

/**
 * The boarding pass that lets someone in. It speaks to someone new first (create an account, or look around the
 * sample trip) and to someone coming back second, since a page that only says "Sign in" reads as if you needed an
 * account already.
 */
export function JoinPass({
  lead,
  demo = true,
  starts = false,
  onDemo,
}: {
  /** A line above the buttons; shown only where an account can be made, since it asks for one. */
  lead?: ReactNode;
  demo?: boolean;
  /** The ways to start without an account (the home page): plan a trip as a guest, start from a link, copy a popular trip. */
  starts?: boolean;
  /** Where to go once the demo account is in, when the page this pass is on isn't one the demo can open. */
  onDemo?: () => void;
}) {
  const { config, clerkEnabled, canCreateAccount: canJoin, signInDev, signInDemo } = useAuth();
  const showDemo = Boolean(config?.demo && demo);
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

  return (
    <div className="ticket overflow-hidden" data-testid="boarding-pass">
      <div className="flex items-center justify-between bg-board px-5 py-3 text-amber">
        <span className="flex items-center gap-2 text-[15px] font-bold tracking-tight">
          <BrandMark className="h-6 w-6" />
          Gadaboo
        </span>
        <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-amber-soft">Boarding pass</span>
      </div>
      <div className="px-5 pb-1 pt-4">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">From</div>
            <div className="font-mono text-2xl font-semibold leading-tight">HOME</div>
          </div>
          <PassArc className="mb-1.5 h-6 min-w-0 flex-1 text-ink-faint" />
          <div className="text-right">
            <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">To</div>
            <div className="font-mono text-2xl font-semibold leading-tight">ANYWHERE</div>
          </div>
        </div>
        <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3 text-sm">
          {[
            ["Passengers", "Your group"],
            ["Fare", "Free"],
            ["Boarding", "Now"],
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">{k}</dt>
              <dd className="truncate font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="space-y-4 px-5 pb-5 pt-4">
        {lead && canJoin ? <p className="text-sm text-ink-soft">{lead}</p> : null}
        {/* Start planning without an account (a guest); signing in is for people who have one. */}
        {starts ? <PlanATripButton /> : null}
        {/* Feature 5: start from a TikTok, an Instagram post, a screenshot or a PDF (as a guest when signed out). */}
        {starts ? <StartFromLinkButton /> : null}
        {clerkEnabled ? (
          <div className="space-y-2.5">
            <ClerkSignUp>
              <Button variant="primary" className="w-full">
                Create a free account
              </Button>
            </ClerkSignUp>
            <p className="text-center text-sm text-ink-soft">
              Been here before?{" "}
              <ClerkSignIn>
                <button type="button" className="font-semibold text-accent-text underline-offset-2 hover:underline">
                  Sign in
                </button>
              </ClerkSignIn>
            </p>
          </div>
        ) : null}
        {config?.devLogin ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void run(() => signInDev(name.trim()));
            }}
          >
            <label htmlFor="dev-name" className="block text-sm font-semibold">
              What should your group call you?
            </label>
            <div className="flex gap-2">
              <Input id="dev-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your first name" autoComplete="name" />
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
                Get started
              </Button>
            </div>
            <p className="text-xs text-ink-faint">Local sign-in, no password. Use the same name next time to get back to your trips.</p>
          </form>
        ) : null}
        {showDemo ? (
          <div className={canJoin ? "border-t border-line pt-4" : ""}>
            <Button className="w-full" disabled={busy} onClick={() =>
                void run(async () => {
                  await signInDemo();
                  onDemo?.();
                })
              }>
              Look around a sample trip first
            </Button>
            <p className="mt-1.5 text-center text-xs text-ink-faint">Read-only, and no account needed.</p>
          </div>
        ) : null}
        {/* Feature 13: trips people shared and listed, to copy and make your own. */}
        {starts ? (
          <Link href="/trips/popular" className="block text-center text-sm text-ink-soft underline-offset-2 hover:text-ink hover:underline" data-testid="popular-link">
            Or browse popular trips to copy
          </Link>
        ) : null}
        {config && !canJoin && !showDemo ? <p className="text-sm text-ink-soft">Signing in isn&apos;t set up here yet.</p> : null}
        {!config ? <Spinner label="Connecting" /> : null}
        {error ? <p className="text-sm text-err">{error}</p> : null}
      </div>
      <div className="perf-x flex items-center justify-between gap-4 px-5 py-3">
        <Barcode className="h-8 w-40 text-ink" />
        <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink-faint">Seat · any</span>
      </div>
    </div>
  );
}

/** The pages inside a trip, in words, by the path segment after the trip's id. */
const TRIP_PAGES: Record<string, string> = {
  swipe: "the ideas this trip's group is voting on",
  map: "this trip's map",
  itinerary: "this trip's itinerary",
  today: "today on this trip",
  bookings: "this trip's bookings",
  "to-book": "this trip's bookings",
  expenses: "this trip's shared costs",
  todos: "this trip's to-do list",
  compare: "this trip's routes, side by side",
  inbox: "this trip's inbox",
  library: "this trip's ideas",
  setup: "this trip's setup",
  print: "this trip's printable itinerary",
  graph: "this trip's graph",
  paths: "the ways between this trip's cities",
};

/** Whether a path is a page of a trip or one of its routes (old /routes/:id links included). */
export function pointsIntoTrip(path: string | null | undefined): boolean {
  const p = path ?? "";
  return Boolean(tripContext(p).tripId) || p.startsWith("/routes/");
}

/** What a signed-out link points at, in words. */
export function destinationFor(path: string | null | undefined): string {
  const p = path ?? "";
  if (!pointsIntoTrip(p)) return "this page";
  if (tripContext(p).routeId || p.startsWith("/routes/")) return "this route";
  const page = p.split("/")[3];
  return (page && TRIP_PAGES[page]) || "this trip";
}

const POINTS = [
  { icon: CardsIcon, title: "Vote on ideas", body: "Everyone swipes through the ideas for each city, and the ones the whole group loves rise to the top." },
  { icon: MapIcon, title: "One route for everyone", body: "The route, the nights in each city and every booking on one map, updated live for the group." },
  { icon: WalletIcon, title: "Costs, sorted", body: "The budget and who owes whom, in any currency, so nobody keeps a spreadsheet." },
];

/**
 * Someone signed out followed a link to a page inside the app (a friend's trip, the ideas to vote on). Instead of the
 * home page's whole pitch, say where the link goes, what Gadaboo is in three lines, and let them in right here: once
 * they're signed in, this same page opens.
 */
export function JoinGate() {
  const path = usePathname();
  const router = useRouter();
  const what = destinationFor(path);
  const intoTrip = pointsIntoTrip(path);
  const { config, canCreateAccount } = useAuth();
  // Until the API says what it offers, assume accounts (the usual case); a demo-only copy then says so.
  const demoOnly = Boolean(config) && !canCreateAccount;
  usePageTitle("Welcome");
  return (
    <main className="mx-auto grid max-w-6xl gap-x-12 gap-y-8 px-4 py-8 sm:px-6 lg:grid-cols-[minmax(0,1fr)_26rem] lg:py-14" data-testid="join-gate">
      <div className="rise space-y-4">
        <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-ink-faint">
          <span className="mr-2.5 inline-block h-[2px] w-[0.9em] rounded-full bg-accent align-[0.32em]" aria-hidden />
          Welcome to Gadaboo
        </div>
        <h1 className="max-w-xl text-3xl font-bold leading-[1.08] tracking-tight sm:text-[2.6rem]">
          {demoOnly ? `This link opens ${what} on Gadaboo.` : `Sign in to see ${what}.`}
        </h1>
        <p className="max-w-lg text-[15px] leading-relaxed text-ink-soft" data-testid="join-gate-pitch">
          {demoOnly ? (
            <>
              Gadaboo is where a group plans a trip together. This copy of Gadaboo doesn&apos;t take new accounts, but you can look around a sample trip to
              see how it works.
            </>
          ) : intoTrip ? (
            <>
              Gadaboo is where a group plans a trip together. Create a free account, or sign in if you&apos;ve been here before, and this page opens right
              here once you&apos;re on the trip.
            </>
          ) : (
            <>
              Gadaboo is where a group plans a trip together. Create a free account, or sign in if you&apos;ve been here before, and I&apos;ll open it for
              you right here.
            </>
          )}
        </p>
        {/* Up with the pitch, before the pass: someone new to the trip needs its invite as well as an account, and
            would otherwise make one only to be told the trip isn't theirs. */}
        {!demoOnly && intoTrip ? (
          <p className="flex max-w-lg gap-2.5 rounded-2xl border border-mark/40 bg-mark/10 px-4 py-3 text-sm" data-testid="join-gate-invite-tip">
            <InfoIcon className="mt-0.5 h-4 w-4 shrink-0 text-mark" aria-hidden />
            <span>
              <b>New to this trip?</b> Ask whoever sent the link for the trip&apos;s invite link (they make it on the trip&apos;s Home page). Opening it adds
              you to the trip.
            </span>
          </p>
        ) : null}
      </div>

      <div id="sign-in" className="scroll-mt-6 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {/* The demo account isn't on the trip this link opens: send it to My trips, where the sample trip is. */}
        <JoinPass onDemo={intoTrip ? () => router.push("/") : undefined} />
      </div>

      <div className="space-y-6">
        <ul className="grid gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
          {POINTS.map(({ icon: Icon, title, body }, i) => (
            <li key={title} className="stagger rounded-2xl border border-line bg-card p-4" style={{ ["--i" as string]: i + 1 }}>
              <Icon className="h-5 w-5 text-accent-text" aria-hidden />
              <p className="mt-2 font-semibold">{title}</p>
              <p className="mt-1 text-sm leading-relaxed text-ink-soft">{body}</p>
            </li>
          ))}
        </ul>
        <p className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <Link href="/" className="font-medium text-sky underline-offset-4 hover:underline">
            Take the tour
          </Link>
          <Link href="/guide" className="font-medium text-sky underline-offset-4 hover:underline">
            How Gadaboo works
          </Link>
        </p>
      </div>
    </main>
  );
}
