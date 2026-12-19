"use client";

import { ClerkProvider, SignInButton, SignUpButton, useAuth as useClerkAuth, useClerk, useUser } from "@clerk/nextjs";
import { useEffect, useRef, type ReactNode } from "react";
import { useAuth } from "./auth";

/** Clerk's provider. This file's parts load through lib/clerk.tsx, only where Clerk is set up. */
export function ClerkRoot({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  return <ClerkProvider publishableKey={publishableKey}>{children}</ClerkProvider>;
}

/** Reports Clerk's session to the Gadaboo auth provider. */
export function ClerkBridge() {
  const { setClerkState } = useAuth();
  const { isLoaded, isSignedIn, getToken } = useClerkAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const name = user?.fullName ?? user?.username ?? undefined;
  const email = user?.primaryEmailAddress?.emailAddress ?? undefined;

  useEffect(() => {
    setClerkState({
      loaded: isLoaded,
      signedIn: Boolean(isSignedIn),
      getToken: () => getTokenRef.current(),
      profile: name || email ? { name, email } : undefined,
      signOut: () => clerk.signOut(),
    });
  }, [isLoaded, isSignedIn, name, email, clerk, setClerkState]);

  return null;
}

export function ClerkSignIn({ children }: { children: ReactNode }) {
  return <SignInButton mode="modal">{children}</SignInButton>;
}

/** Opens Clerk's create-an-account form, for someone who has never been here. */
export function ClerkSignUp({ children }: { children: ReactNode }) {
  return <SignUpButton mode="modal">{children}</SignUpButton>;
}
