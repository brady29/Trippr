/**
 * Whether this device may be signed in, worked out before any script loads: a token the API issued (dev sign-in, the
 * demo, a guest) in localStorage, or Clerk's cookies. Clerk keeps `__client_uat` (suffixed on some setups) at the time
 * the client last changed, and "0" once signed out; with neither it and no `__session`, Clerk's own server check says
 * signed out without asking anyone. Without a hint the welcome can show at once, instead of waiting for Clerk to load.
 */

/** Where the API-issued token is kept (lib/auth.tsx reads and writes it). */
export const TOKEN_KEY = "trippr.token";

const CLERK_SESSION = /(?:^|;\s*)(?:__client_uat(?:_[\w-]+)?=(?!0(?:;|$))[^;]|__session(?:_[\w-]+)?=[^;])/;

export function clerkSessionHint(cookie: string): boolean {
  return CLERK_SESSION.test(cookie);
}

/**
 * Runs before first paint (inlined in the root layout): marks <html data-auth="maybe"> when someone may be signed in,
 * so pages drawn on the server for someone signed out (the welcome, the public bar) stay hidden for them until the
 * account is checked, and a spinner shows instead.
 */
export const AUTH_BOOT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(TOKEN_KEY)})||${CLERK_SESSION}.test(document.cookie))document.documentElement.dataset.auth="maybe"}catch(e){}`;
