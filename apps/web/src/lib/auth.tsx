"use client";

import { PLACEHOLDER_NAME, type AuthToken, type BookingProviderInfo, type ClaimResult, type Me, type TripListItem } from "@gadaboo/contracts";
import { keys } from "./query-keys";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, setTokenGetter, storage } from "./api";
import { forgetDevice } from "./persist";
import { unsubscribe as unsubscribePush } from "./push";
import { clerkSessionHint, TOKEN_KEY } from "./session-hint";
import { loadDraft } from "./signup-draft";

/** The last account that signed in on this device, so the app can open offline. */
const ME_KEY = "trippr.me";
/** How long to wait for Clerk before opening this device's saved copy (Clerk may be unreachable). */
const CLERK_GRACE_MS = 6000;

function cachedMe(): Me | null {
  try {
    const raw = storage.get(ME_KEY);
    return raw ? (JSON.parse(raw) as Me) : null;
  } catch {
    return null;
  }
}

export interface ClerkState {
  loaded: boolean;
  signedIn: boolean;
  getToken?: () => Promise<string | null>;
  profile?: { name?: string; email?: string };
  signOut?: () => Promise<void>;
}

interface AuthConfig {
  devLogin: boolean;
  demo: boolean;
  external: boolean;
  /** Booking links go through the API's /go/ redirect, which adds affiliate parameters (AFFILIATES_JSON). */
  affiliates?: boolean;
  /** "Plan a trip" without an account (spec feature 2). */
  guests?: boolean;
  /** Cloudflare Turnstile's site key, when the API checks guests with it. */
  turnstileSiteKey?: string | null;
  /** "Start from a link or a screenshot" (spec feature 5). */
  seed?: boolean;
  /** The booking provider (feature 3, step 2): Book buttons show only when there is one. */
  booking?: BookingProviderInfo | null;
  /** Where people's own email addresses live (username@this); null or missing when this deployment gives none. */
  inboxDomain?: string | null;
}

interface AuthContextValue {
  status: "loading" | "signedIn" | "signedOut";
  me: Me | null;
  /** Signed in from this device's saved copy because the API (or Clerk) can't be reached. */
  offline: boolean;
  config: AuthConfig | undefined;
  clerkEnabled: boolean;
  /**
   * Whether someone can make an account or sign in here (Clerk, or the local name-only sign-in), as against only the
   * read-only demo, or nothing. Copy that asks for an account is shown only when this is true.
   */
  canCreateAccount: boolean;
  signInDev(name: string, email?: string): Promise<void>;
  signInDemo(): Promise<void>;
  /** Start as a guest on this device (with Turnstile's token when the API asks for one). */
  startAsGuest(turnstileToken?: string): Promise<void>;
  /** Signed in as a guest: nothing is kept until they sign up. */
  isGuest: boolean;
  /** Moving the guest's trips to the new account failed; they're still the guest. */
  claimError: string | null;
  retryClaim(): void;
  signOut(): Promise<void>;
  /** Takes the account as the API just returned it (after choosing a username, say). */
  updateMe(user: Me): void;
  /** Used by the Clerk bridge to report its state. */
  setClerkState(state: ClerkState): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Two token sources: one this API issued (dev sign-in, demo), kept in
 * localStorage, and the Clerk session when Clerk is configured. A local
 * token wins so the demo works on a deployment that also has Clerk.
 */
export function AuthProvider({ children, clerkEnabled }: { children: ReactNode; clerkEnabled: boolean }) {
  const queryClient = useQueryClient();
  const [localToken, setLocalToken] = useState<string | null | undefined>(undefined);
  // Whether Clerk's cookies say this device has a Clerk session. Without one there is nothing for Clerk to find, so
  // someone new sees the welcome at once instead of after Clerk's script has loaded.
  const [clerkHint, setClerkHint] = useState(false);
  const [clerk, setClerk] = useState<ClerkState>({ loaded: !clerkEnabled, signedIn: false });
  const [me, setMe] = useState<Me | null>(null);
  const [status, setStatus] = useState<AuthContextValue["status"]>("loading");
  const [offline, setOffline] = useState(false);
  // Bumped when the connection comes back, to check the account again.
  const [attempt, setAttempt] = useState(0);
  const clerkRef = useRef(clerk);
  clerkRef.current = clerk;
  const localRef = useRef(localToken);
  localRef.current = localToken;
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimAttempt, setClaimAttempt] = useState(0);
  const claiming = useRef(false);

  // Register the token getter during the first render: child components'
  // effects (and their queries) run before this provider's effects.
  useState(() => {
    setTokenGetter(async () => {
      if (localRef.current === undefined) localRef.current = storage.get(TOKEN_KEY);
      if (localRef.current) return localRef.current;
      const c = clerkRef.current;
      return c.signedIn && c.getToken ? c.getToken() : null;
    });
    return null;
  });

  const config = useQuery({
    queryKey: keys.authConfig,
    queryFn: () => api<AuthConfig>("/auth/config"),
    staleTime: Infinity,
    retry: 1,
  });

  useEffect(() => {
    setClerkHint(clerkEnabled && clerkSessionHint(document.cookie));
    setLocalToken(storage.get(TOKEN_KEY));
    const onOnline = () => setAttempt((n) => n + 1);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [clerkEnabled]);

  // Opened from the saved copy: as soon as any request gets an answer again (the network came back, or a VPN was
  // turned on without the browser noticing a change), check the account again so the app leaves offline mode.
  useEffect(() => {
    if (!offline) return;
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "success" && event.query.queryKey[0] !== keys.authConfig[0]) setAttempt((n) => n + 1);
    });
  }, [offline, queryClient]);

  // Clerk loads from its own servers. Offline, or where they can't be reached, open the saved copy instead of waiting forever.
  useEffect(() => {
    if (clerk.loaded || localToken === undefined || localToken || !clerkHint) return;
    const saved = cachedMe();
    if (!saved) return;
    const goOffline = () => {
      setMe(saved);
      setOffline(true);
      setStatus("signedIn");
    };
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      goOffline();
      return;
    }
    const timer = setTimeout(goOffline, CLERK_GRACE_MS);
    return () => clearTimeout(timer);
  }, [clerk.loaded, localToken, clerkHint]);

  useEffect(() => {
    if (localToken === undefined) return;
    // Wait for Clerk only when it may have a session to report, or to keep the token-first order below.
    if (!clerk.loaded && (clerkHint || localToken)) return;
    if (!localToken && !clerk.signedIn) {
      setMe(null);
      setOffline(false);
      setStatus("signedOut");
      return;
    }
    let cancelled = false;
    const signedIn = (user: Me) => {
      storage.set(ME_KEY, JSON.stringify(user));
      setMe(user);
      setOffline(false);
      setStatus("signedIn");
    };
    // Straight after sign-up the first trip is only made once the list of trips says there are none (app/page.tsx):
    // ask for the list alongside the account rather than after it. Only while the welcome page's answers wait here.
    if (loadDraft()) void queryClient.prefetchQuery({ queryKey: keys.trips, queryFn: () => api<TripListItem[]>("/trips") });
    (async () => {
      try {
        const user = await api<Me>("/me");
        const profile = clerk.profile;
        // Clerk session tokens carry no name or email by default; copy them from the Clerk
        // profile once. The email lets the trip inbox recognise mail you send it.
        const patch =
          !localToken && profile
            ? {
                ...(profile.name && user.name === PLACEHOLDER_NAME ? { name: profile.name } : {}),
                ...(profile.email && !user.email ? { email: profile.email } : {}),
              }
            : {};
        // A Clerk username isn't copied over: it would be an email address of its own, and each trip has one now.
        if (cancelled) return;
        signedIn(user);
        // The app opens without waiting for the copy: the name and email arrive a moment later. If it fails, the
        // next sign-in tries again (the account still has the placeholder name or no email).
        if (Object.keys(patch).length) {
          api<Me>("/me", { method: "PATCH", body: patch })
            .then((patched) => {
              if (!cancelled && patched) signedIn(patched);
            })
            .catch(() => undefined);
        }
      } catch (error) {
        if (cancelled) return;
        const saved = cachedMe();
        if (error instanceof ApiError && error.code === "network" && saved) {
          // Can't reach the API: open what this device saved last time.
          setMe(saved);
          setOffline(true);
          setStatus("signedIn");
          return;
        }
        if (error instanceof ApiError && error.status === 401 && localToken) {
          storage.set(TOKEN_KEY, null);
          setLocalToken(null);
        }
        setMe(null);
        setOffline(false);
        setStatus("signedOut");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [localToken, clerkHint, clerk.loaded, clerk.signedIn, clerk.profile, attempt, queryClient]);

  const adoptToken = useCallback(
    (auth: AuthToken) => {
      queryClient.clear();
      storage.set(TOKEN_KEY, auth.token);
      // Calls made straight after (a guest starting from a link, then reading it) carry the new token at once.
      localRef.current = auth.token;
      setLocalToken(auth.token);
    },
    [queryClient],
  );

  // A guest who signs up with Clerk: their local guest token still wins, so move the guest's trips to the Clerk
  // account, then drop the guest token and carry on as the account.
  const isGuest = Boolean(me?.guest && localToken);
  useEffect(() => {
    if (!isGuest || !clerk.signedIn || !clerk.getToken || !localToken || claiming.current) return;
    claiming.current = true;
    (async () => {
      try {
        const token = await clerk.getToken!();
        if (!token) throw new Error("no session");
        await api<ClaimResult>("/auth/claim", { method: "POST", token, body: { guestToken: localToken } });
        setClaimError(null);
        queryClient.clear();
        storage.set(TOKEN_KEY, null);
        setLocalToken(null);
      } catch (error) {
        setClaimError(error instanceof Error ? error.message : "Your trips couldn't be moved to your account.");
      } finally {
        claiming.current = false;
      }
    })();
  }, [isGuest, clerk, localToken, queryClient, claimAttempt]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      me,
      offline,
      config: config.data,
      clerkEnabled,
      canCreateAccount: clerkEnabled || Boolean(config.data?.devLogin),
      async signInDev(name, email) {
        const next = await api<AuthToken>("/auth/dev-login", { method: "POST", body: { name, ...(email ? { email } : {}) } });
        // Signing up from a guest session keeps everything the guest did.
        if (me?.guest && localToken) await api<ClaimResult>("/auth/claim", { method: "POST", token: next.token, body: { guestToken: localToken } });
        adoptToken(next);
      },
      async startAsGuest(turnstileToken) {
        adoptToken(await api<AuthToken>("/auth/guest", { method: "POST", body: turnstileToken ? { turnstileToken } : {} }));
      },
      isGuest,
      claimError,
      retryClaim: () => setClaimAttempt((n) => n + 1),
      async signInDemo() {
        adoptToken(await api<AuthToken>("/auth/demo", { method: "POST" }));
      },
      async signOut() {
        queryClient.clear();
        storage.set(ME_KEY, null);
        // The next person to sign in here shouldn't get this account's notifications.
        await unsubscribePush().catch(() => undefined);
        await forgetDevice();
        storage.set(TOKEN_KEY, null);
        setLocalToken(null);
        if (!localToken && clerk.signOut) await clerk.signOut();
      },
      updateMe(user) {
        const next = { ...user, isDemo: me?.isDemo };
        storage.set(ME_KEY, JSON.stringify(next));
        setMe(next);
      },
      setClerkState: setClerk,
    }),
    [status, me, offline, config.data, clerkEnabled, adoptToken, queryClient, localToken, clerk, isGuest, claimError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
