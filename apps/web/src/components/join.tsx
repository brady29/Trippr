"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { ClerkSignIn, ClerkSignUp } from "@/lib/clerk";
import { tripContext } from "@/lib/routes";
import { usePageTitle } from "@/lib/title";
import { Wordmark } from "./brand";
import { PlanATripButton } from "./guest";
import { StartFromLinkButton } from "./seed-start";
import { CardsIcon, InfoIcon, MapIcon, WalletIcon } from "./icons";
import { Button, Input, Spinner } from "./ui";

/**
 * The card that lets someone in: create an account, or sign in. It speaks to someone new first (create an account, or
 * look around the sample trip) and to someone coming back second, since a page that only says "Sign in" reads as if
 * you needed an account already.
 */
export function JoinCard({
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
  /** Where to go once the demo account is in, when the page this card is on isn't one the demo can open. */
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
    <div className="overflow-hidden rounded-2xl border border-line bg-card shadow-[0_1px_2px_rgb(0_0_0/0.25),0_24px_50px_-28px_rgb(0_0_0/0.7)]" data-testid="join-card">
      <div className="px-5 pt-5">
        <Wordmark className="text-lg text-ink" />
        <h2 className="title mt-3 text-2xl leading-tight text-ink">{canJoin ? "Create your free account" : "Take a look around"}</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">
          {canJoin ? "Free for the whole group, and no card needed. One invite link brings everyone onto the same plan." : "Open the sample trip to see how a group plans together."}
        </p>
      </div>
      <div className="space-y-4 px-5 pb-5 pt-4">
        {lead && canJoin ? <p className="text-sm text-ink-soft">{lead}</p> : null}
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
        {/* The ways in without an account, after the account itself: plan as a guest, or start from a TikTok, an
            Instagram post, a screenshot or a PDF (feature 5). Where no account can be made, the guest's is the way in. */}
        {starts && config?.guests ? (
          <div className={`space-y-3 ${canJoin ? "border-t border-line pt-4" : ""}`}>
            {canJoin ? <p className="text-xs font-semibold text-ink-soft">Not ready for an account?</p> : null}
            <PlanATripButton variant={canJoin ? "secondary" : "primary"} />
            <StartFromLinkButton />
          </div>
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
    </div>
  );
}

/**
 * "Sign in", small, for the welcome page's first screen: someone coming back shouldn't have to go through the
 * questions for someone new. With Clerk it opens the sign-in form; otherwise it goes down to the account card.
 */
export function SignInLink({ className = "" }: { className?: string }) {
  const { clerkEnabled } = useAuth();
  const cls = `font-semibold text-accent-text underline-offset-2 hover:underline ${className}`;
  if (clerkEnabled) {
    return (
      <ClerkSignIn>
        <button type="button" className={cls} data-testid="welcome-sign-in-link">
          Sign in
        </button>
      </ClerkSignIn>
    );
  }
  return (
    <a href="#sign-in" className={cls} data-testid="welcome-sign-in-link">
      Sign in
    </a>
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
        <h1 className="max-w-xl text-3xl leading-[1.08] sm:text-[2.6rem]">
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
        {/* Up with the pitch, before the account card: someone new to the trip needs its invite as well as an account, and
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
        <JoinCard onDemo={intoTrip ? () => router.push("/") : undefined} />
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
