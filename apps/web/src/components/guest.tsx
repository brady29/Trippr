"use client";

import { GUEST_LIFETIME_DAYS, GUEST_WARN_DAYS } from "@gadaboo/contracts";
import { daysBetween } from "@gadaboo/rules";
import { useEffect, useRef, useState } from "react";
import { SIGN_UP_NEEDED_EVENT } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { ClerkSignUp } from "@/lib/clerk";
import { useDialogFocus } from "@/lib/focus";
import { localToday } from "@/lib/local-date";
import { turnstileToken } from "@/lib/turnstile";
import { Button, Input } from "./ui";

/**
 * Guests (spec feature 2): "Plan a trip" without an account, the banner that reminds them nothing is kept until they
 * sign up, and the sign-up sheet that opens when they try something that needs an account. Signing up keeps
 * everything they did.
 */

/**
 * Starts a guest session on this device, with Turnstile's token when the API checks one. `ready` is false when this
 * deployment doesn't take guests. Used by "Plan a trip", "Start from a link or a screenshot" and "Copy to my trips".
 */
export function useStartGuest(): { ready: boolean; start(): Promise<void> } {
  const { config, startAsGuest } = useAuth();
  return {
    ready: Boolean(config?.guests),
    async start() {
      const token = config?.turnstileSiteKey ? await turnstileToken(config.turnstileSiteKey) : undefined;
      await startAsGuest(token);
    },
  };
}

/** "Plan a trip": starts a guest session on this device, checked by Turnstile when the API asks for it. */
export function PlanATripButton({ className = "", variant = "primary" }: { className?: string; variant?: "primary" | "secondary" }) {
  const { config, startAsGuest } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!config?.guests) return null;
  return (
    <div className={`space-y-1.5 ${className}`}>
      <Button
        variant={variant}
        className="w-full"
        disabled={busy}
        data-testid="plan-a-trip"
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const token = config.turnstileSiteKey ? await turnstileToken(config.turnstileSiteKey) : undefined;
            await startAsGuest(token);
          } catch (e) {
            setError(e instanceof Error ? e.message : "That didn't work. Try again.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Starting…" : "Plan a trip"}
      </Button>
      <p className="text-center text-xs text-ink-soft">No account needed. Sign up later to keep it.</p>
      {error ? <p className="text-sm text-err">{error}</p> : null}
    </div>
  );
}

/** Sign up with Clerk, or with a name where local sign-in is on. Everything the guest did comes along. */
export function SignUpOptions({ onDone }: { onDone?: () => void }) {
  const { config, clerkEnabled, signInDev } = useAuth();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      {clerkEnabled ? (
        <ClerkSignUp>
          <Button variant="primary" className="w-full" data-testid="sign-up-clerk">
            Sign up
          </Button>
        </ClerkSignUp>
      ) : null}
      {config?.devLogin ? (
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name.trim()) return;
            setBusy(true);
            setError(null);
            try {
              await signInDev(name.trim());
              onDone?.();
            } catch (err) {
              setError(err instanceof Error ? err.message : "That didn't work. Try again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <label htmlFor="sign-up-name" className="block text-xs font-medium text-ink-soft">
            Your name (local sign-in)
          </label>
          <div className="flex gap-2">
            <Input id="sign-up-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your first name" autoComplete="name" />
            <Button type="submit" variant="primary" disabled={busy || !name.trim()} data-testid="sign-up-local">
              Sign up
            </Button>
          </div>
        </form>
      ) : null}
      {error ? <p className="text-sm text-err">{error}</p> : null}
    </div>
  );
}

/** The sheet that opens when a guest tries something that needs an account (the API's `sign_up_needed`). */
export function SignUpSheet() {
  const { isGuest } = useAuth();
  const [message, setMessage] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const open = (e: Event) => setMessage((e as CustomEvent<string>).detail || "Sign up to do that.");
    const manual = () => setMessage("Sign up to keep your trips. Everything you planned comes with you.");
    window.addEventListener(SIGN_UP_NEEDED_EVENT, open);
    window.addEventListener("gadaboo:sign-up", manual);
    return () => {
      window.removeEventListener(SIGN_UP_NEEDED_EVENT, open);
      window.removeEventListener("gadaboo:sign-up", manual);
    };
  }, []);
  // Once they've signed up, the sheet has done its job.
  useEffect(() => {
    if (!isGuest) setMessage(null);
  }, [isGuest]);
  if (!message) return null;
  return <SheetBody box={box} message={message} onClose={() => setMessage(null)} />;
}

function SheetBody({ box, message, onClose }: { box: React.RefObject<HTMLDivElement | null>; message: string; onClose: () => void }) {
  useDialogFocus(box, onClose);
  return (
    <div ref={box} className="fixed inset-0 z-[66] flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="sign-up-title" data-testid="sign-up-sheet">
      <div className="stage-backdrop absolute inset-0 bg-board/50" aria-hidden onClick={onClose} />
      <div className="stage-dialog relative w-full max-w-md space-y-3 rounded-t-2xl border border-line bg-card p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <h2 id="sign-up-title" className="title text-lg font-semibold">
            Sign up to keep going
          </h2>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Not now
          </Button>
        </div>
        <p className="text-sm text-ink-soft">{message}</p>
        <SignUpOptions onDone={onClose} />
      </div>
    </div>
  );
}

/** Opens the sign-up sheet from anywhere (the banner, the account menu). */
export const openSignUp = () => window.dispatchEvent(new Event("gadaboo:sign-up"));

/** On every page for guests: nothing is kept until they sign up, and when it will be deleted. */
export function GuestBanner() {
  const { me, isGuest, claimError, retryClaim } = useAuth();
  if (!isGuest || !me) return null;
  const today = localToday();
  const since = me.guestSince ? me.guestSince.slice(0, 10) : today;
  const age = Math.max(0, daysBetween(since, today));
  const left = Math.max(1, GUEST_LIFETIME_DAYS - age);
  const warn = age >= GUEST_WARN_DAYS;
  return (
    <div
      className={`sticky top-0 z-30 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-1.5 text-center text-xs font-medium print:hidden ${warn || claimError ? "bg-warn text-on-warn" : "bg-board text-amber-soft"}`}
      role="status"
      data-testid="guest-banner"
    >
      <span>
        {claimError
          ? `Your trips didn't move to your account: ${claimError}`
          : warn
            ? `You're a guest. Sign up within ${left} day${left === 1 ? "" : "s"} or your trips are deleted.`
            : "You're planning as a guest. Sign up to keep your trips and invite friends."}
      </span>
      {claimError ? (
        <button className="underline underline-offset-2" onClick={retryClaim}>
          Try again
        </button>
      ) : (
        <button className="underline underline-offset-2" onClick={openSignUp} data-testid="guest-sign-up">
          Sign up
        </button>
      )}
    </div>
  );
}
