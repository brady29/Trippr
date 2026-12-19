"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

export const CLERK_KEY = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";

// Clerk's code (about 60 KB compressed) loads only where Clerk is set up. The key is fixed when the app is built, so
// without one these are never loaded. With one they are drawn on the server and their code is preloaded.
const clerk = CLERK_KEY
  ? {
      Root: dynamic(() => import("./clerk-impl").then((m) => m.ClerkRoot)),
      Bridge: dynamic(() => import("./clerk-impl").then((m) => m.ClerkBridge)),
      SignIn: dynamic(() => import("./clerk-impl").then((m) => m.ClerkSignIn)),
      SignUp: dynamic(() => import("./clerk-impl").then((m) => m.ClerkSignUp)),
    }
  : null;

export function MaybeClerkProvider({ children }: { children: ReactNode }) {
  if (!clerk) return <>{children}</>;
  return <clerk.Root publishableKey={CLERK_KEY}>{children}</clerk.Root>;
}

/** Reports Clerk's session to the Gadaboo auth provider. Rendered only when Clerk is configured. */
export function ClerkBridge() {
  return clerk ? <clerk.Bridge /> : null;
}

export function ClerkSignIn({ children }: { children: ReactNode }) {
  return clerk ? <clerk.SignIn>{children}</clerk.SignIn> : <>{children}</>;
}

/** Opens Clerk's create-an-account form, for someone who has never been here. */
export function ClerkSignUp({ children }: { children: ReactNode }) {
  return clerk ? <clerk.SignUp>{children}</clerk.SignUp> : <>{children}</>;
}
