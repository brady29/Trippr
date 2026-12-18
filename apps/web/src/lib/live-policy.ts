/**
 * When the trip's live stream listens, and how long it waits before trying again. Plain rules, so they can be read
 * and tested without a connection; live.ts holds the timers and the connection they steer.
 */

/** Stop listening after this long without any interaction, so idle tabs don't keep the API busy. */
export const IDLE_MS = 15 * 60_000;

/** The wait before the first retry of a dropped connection; it doubles each time, up to the longest. */
export const FIRST_RETRY_MS = 2000;
export const LONGEST_RETRY_MS = 30_000;

export interface Listening {
  /** The page has gone, or the trip has. */
  stopped: boolean;
  /** Stopped on purpose because you're away (idle, or the tab hidden). */
  away: boolean;
  /** The tab is the one you're looking at. */
  visible: boolean;
}

/** Whether to open a connection now: never for a page that has gone or a tab nobody is looking at. */
export const mayConnect = ({ stopped, visible }: Pick<Listening, "stopped" | "visible">) => !stopped && visible;

/**
 * Whether a stream that just ended is tried again. Only a dropped connection is: one stopped because you're away
 * waits for you instead.
 */
export const retriesAfterEnd = ({ stopped, away, visible }: Listening) => !stopped && !away && visible;

/**
 * How long to wait before the retry, and the wait for the one after. `soon`: you came back before the stopped stream
 * had finished closing, so it reconnects at once and the backoff is left as it was.
 */
export function nextRetry(backoff: number, soon: boolean): { wait: number; backoff: number } {
  if (soon) return { wait: 0, backoff };
  return { wait: backoff, backoff: Math.min(backoff * 2, LONGEST_RETRY_MS) };
}
