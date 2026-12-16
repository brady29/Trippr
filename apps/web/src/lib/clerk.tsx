"use client";

import { ClerkProvider, SignInButton, SignUpButton, useAuth as useClerkAuth, useClerk, useUser } from "@clerk/nextjs";
import { useEffect, useRef, type ReactNode } from "react";
import { useAuth } from "./auth";

export const CLERK_KEY = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";

export function MaybeClerkProvider({ children }: { children: ReactNode }) {
  if (!CLERK_KEY) return <>{children}</>;
  return <ClerkProvider publishableKey={CLERK_KEY}>{children}</ClerkProvider>;
}

/** Reports Clerk's session to the Gadaboo auth provider. Rendered only when Clerk is configured. */
export function ClerkBridge() {
  const { setClerkState } = useAuth();
  const { isLoaded, isSignedIn, getToken } = useClerkAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const name = user?.fullName ?? user?.username ?? undefined;
  const email = user?.primaryEmailAddress?.emailAddress ?? undefined;
  const username = user?.username ?? undefined;

  useEffect(() => {
    setClerkState({
      loaded: isLoaded,
      signedIn: Boolean(isSignedIn),
      getToken: () => getTokenRef.current(),
      profile: name || email || username ? { name, email, username } : undefined,
      signOut: () => clerk.signOut(),
    });
  }, [isLoaded, isSignedIn, name, email, username, clerk, setClerkState]);

  return null;
}

export function ClerkSignIn({ children }: { children: ReactNode }) {
  return <SignInButton mode="modal">{children}</SignInButton>;
}

/** Opens Clerk's create-an-account form, for someone who has never been here. */
export function ClerkSignUp({ children }: { children: ReactNode }) {
  return <SignUpButton mode="modal">{children}</SignUpButton>;
}
