import { z } from "zod";

/**
 * Starting without signing in (spec feature 2): a guest account on this device, and moving it to a real account.
 */

/** POST /auth/guest. The Cloudflare Turnstile token, when the server checks one. */
export const guestSignInBody = z.object({
  turnstileToken: z.string().max(4096).optional(),
});

/** POST /auth/claim, sent with the new account's token: the guest token whose trips move to it. */
export const claimBody = z.object({
  guestToken: z.string().min(20).max(4096),
});

/** What POST /auth/claim moved to the account. */
export interface ClaimResult {
  trips: string[];
  votes: number;
  comments: number;
  threads: number;
  expenses: number;
  taste: boolean;
}

/** What /auth/config says about guests. */
export interface GuestConfig {
  /** POST /auth/guest is open. */
  guests: boolean;
  /** Cloudflare Turnstile's site key, when the server checks guests with it. */
  turnstileSiteKey: string | null;
}

/** Trips a guest may own; more need an account. */
export const GUEST_TRIP_LIMIT = 2;
/** Days without a visit after which an unclaimed guest and their trips are deleted. */
export const GUEST_LIFETIME_DAYS = 30;
/** Days after which the guest banner warns about the above. */
export const GUEST_WARN_DAYS = 20;
