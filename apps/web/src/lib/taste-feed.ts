import type { LibraryActivity } from "@gadaboo/contracts";

export type Vote = -1 | 0 | 1;

/**
 * Up and down votes as on a forum: pressing the arrow you already chose takes the vote back, and pressing the other
 * one switches to it.
 */
export function toggleVote(current: Vote, pressed: 1 | -1): Vote {
  return current === pressed ? 0 : pressed;
}

/** An idea's score and counts with this member's vote as it is now on screen, which the server may not have yet. */
export function tally(a: Pick<LibraryActivity, "votes" | "myVote" | "ups" | "downs">, mine: Vote) {
  const ups = (a.ups ?? Math.max(0, a.votes)) - (a.myVote === 1 ? 1 : 0) + (mine === 1 ? 1 : 0);
  const downs = (a.downs ?? Math.max(0, -a.votes)) - (a.myVote === -1 ? 1 : 0) + (mine === -1 ? 1 : 0);
  return { score: a.votes - a.myVote + mine, ups: Math.max(0, ups), downs: Math.max(0, downs) };
}

/**
 * Where to ask for the next page of ideas this member hasn't voted on. Every idea they voted on since the feed
 * loaded has left that list, so the next unseen one is earlier than the count already shown. It starts a little
 * earlier still, in case a vote hasn't reached the server yet; ideas already in the feed are dropped on arrival.
 */
export function resumeOffset(shown: number, votedSince: number, overlap = 10): number {
  return Math.max(0, shown - votedSince - overlap);
}

/** A page of ideas as the feed reads it: the ideas, and where the page after it starts (null on the last). */
export interface FeedPage<T extends { id: string }> {
  items: T[];
  nextOffset: number | null;
}

/** A page the screen must ask for. Each one has its own number, so an answer to an older one can be told apart. */
export interface FeedFetch {
  request: number;
  /** null is the whole trip. */
  city: string | null;
  offset: number;
}

/**
 * The feed of ideas this member hasn't voted on: which are showing, whether more are on their way, and the page to
 * ask for next. It only changes through `feedStep`.
 */
export interface FeedState<T extends { id: string }> {
  /** null is the whole trip; a city code narrows the feed to that city. */
  city: string | null;
  /** The ideas in the feed, in the order shown. No idea is in it twice. */
  items: T[];
  loading: boolean;
  error: unknown;
  /** Nothing more to ask for: the last page came, or the pages asked for held only ideas already in the feed. */
  exhausted: boolean;
  /** Where the feed should be once the latest ideas are on the page; null leaves it where it is. */
  land: number | null;
  /** The page to ask for now. Only its answer may change the feed. */
  fetch: FeedFetch | null;
  /** The number of the latest page asked for. */
  request: number;
  /** Pages asked for in a row that held nothing new. */
  tries: number;
  /** Whether the load under way started the feed again, for a new filter. */
  reset: boolean;
}

export type FeedEvent<T extends { id: string }> =
  /** The feed opened, or the member picked another city (or the whole trip): start again from the first idea. */
  | { type: "cityChanged"; city: string | null }
  /** The member is near the end of the ideas loaded. `votedSince` is how many of them they have voted on. */
  | { type: "moreWanted"; votedSince: number }
  /** A page came back. `active` is the card showing now: one past the last idea is the closing card. */
  | { type: "pageArrived"; request: number; page: FeedPage<T>; active: number }
  | { type: "pageFailed"; request: number; error: unknown };

/** A page that holds only ideas already in the feed is followed by the one after it, this many times at most. */
export const FEED_TRIES = 5;

/** The feed before anything was asked for: waiting, with nothing to show. */
export function emptyFeed<T extends { id: string }>(): FeedState<T> {
  return { city: null, items: [], loading: true, error: null, exhausted: false, land: null, fetch: null, request: 0, tries: 0, reset: false };
}

/** Whether to ask for more ideas now: a few are kept ready below the one showing. */
export function wantsMore<T extends { id: string }>(s: FeedState<T>, active: number): boolean {
  return !s.loading && !s.exhausted && !s.error && s.items.length > 0 && active >= s.items.length - 5;
}

/**
 * How many ideas in the feed this member has voted on since they loaded. Those have left the server's list of
 * ideas they haven't voted on.
 */
export function votedSince<T extends { id: string }>(items: T[], shown: Record<string, Vote>): number {
  return items.filter((a) => (shown[a.id] ?? 0) !== 0).length;
}

export function feedStep<T extends { id: string }>(s: FeedState<T>, e: FeedEvent<T>): FeedState<T> {
  switch (e.type) {
    case "cityChanged": {
      const request = s.request + 1;
      return { city: e.city, items: [], loading: true, error: null, exhausted: false, land: null, fetch: { request, city: e.city, offset: 0 }, request, tries: 0, reset: true };
    }
    case "moreWanted": {
      const request = s.request + 1;
      const offset = resumeOffset(s.items.length, e.votedSince);
      return { ...s, loading: true, error: null, land: null, fetch: { request, city: s.city, offset }, request, tries: 0, reset: false };
    }
    case "pageFailed":
      // Only the latest request may change the feed.
      if (!s.fetch || e.request !== s.fetch.request) return s;
      return { ...s, loading: false, error: e.error, fetch: null };
    case "pageArrived": {
      // Only the latest request may fill the feed: switching city mid-load must not mix feeds.
      if (!s.fetch || e.request !== s.fetch.request) return s;
      const seen = new Set(s.items.map((a) => a.id));
      const fresh = e.page.items.filter((a) => !seen.has(a.id));
      const end = e.page.nextOffset === null;
      const tries = s.tries + 1;
      // A page can come back holding only ideas already in the feed; then ask for the one after it.
      if (!fresh.length && e.page.nextOffset !== null && tries < FEED_TRIES) {
        const request = s.request + 1;
        return { ...s, fetch: { request, city: s.city, offset: e.page.nextOffset }, request, tries };
      }
      // A new filter starts at its first idea. Ideas that arrive while the closing card is showing take its place:
      // the first of them is shown, where the spinner was.
      const land = s.reset ? 0 : fresh.length && e.active >= s.items.length ? s.items.length : null;
      // Pages that only repeat ideas already shown end the feed too, rather than asking again and again.
      return { ...s, items: [...s.items, ...fresh], loading: false, exhausted: end || !fresh.length, land, fetch: null, tries, reset: false };
    }
  }
}

/** One idea's vote on its way to the server. */
interface Sending {
  busy: boolean;
  /** The vote on its way, while busy. */
  sent: Vote;
  /** The latest press made while one was on its way; it waits for that one to finish. */
  next: Vote | null;
  /** The last vote the server accepted. */
  saved: Vote;
}

/**
 * This member's votes as they are on screen, and what is on its way to the server. One vote at a time per idea, so
 * two quick presses can't reach the server in the wrong order: while one is on its way, only the latest press waits
 * behind it. If the server refuses, the screen goes back to what it last accepted.
 */
export interface VoteQueue {
  /** Votes as shown, by idea. Kept across filters, so a vote still on its way shows. */
  shown: Record<string, Vote>;
  sending: Record<string, Sending>;
}

export type VoteEvent =
  /**
   * The member's vote on an idea is now `value` (0 takes it back). `saved` is the vote the server had for it when
   * the idea loaded. With `send` false the vote only shows on screen, as for the read-only demo account.
   */
  | { type: "voted"; id: string; value: Vote; saved: Vote; send: boolean }
  /** The server accepted the vote that was on its way. */
  | { type: "settled"; id: string }
  /** The server refused the vote that was on its way. */
  | { type: "failed"; id: string };

/** A vote the screen must send to the server now. */
export interface VoteSend {
  id: string;
  value: Vote;
}

export const noVotes: VoteQueue = { shown: {}, sending: {} };

/** This member's vote on an idea as it shows now, which the server may not have yet. */
export function voteOn(q: VoteQueue, a: { id: string; myVote: Vote }): Vote {
  return q.shown[a.id] ?? a.myVote;
}

/** The queue after an event, and the vote to send because of it, if any. */
export function voteStep(q: VoteQueue, e: VoteEvent): [VoteQueue, VoteSend | null] {
  if (e.type === "voted") {
    const shown = { ...q.shown, [e.id]: e.value };
    if (!e.send) return [{ ...q, shown }, null];
    const was = q.sending[e.id] ?? { busy: false, sent: e.saved, next: null, saved: e.saved };
    if (was.busy) return [{ shown, sending: { ...q.sending, [e.id]: { ...was, next: e.value } } }, null];
    return [{ shown, sending: { ...q.sending, [e.id]: { ...was, busy: true, sent: e.value } } }, { id: e.id, value: e.value }];
  }
  const was = q.sending[e.id];
  if (!was?.busy) return [q, null];
  const saved = e.type === "settled" ? was.sent : was.saved;
  // A refused vote goes back to what the server last accepted, unless a later press is waiting to be sent.
  const shown = e.type === "failed" && was.next === null ? { ...q.shown, [e.id]: saved } : q.shown;
  const next = was.next;
  if (next !== null && next !== saved) {
    return [{ shown, sending: { ...q.sending, [e.id]: { busy: true, sent: next, next: null, saved } } }, { id: e.id, value: next }];
  }
  return [{ shown, sending: { ...q.sending, [e.id]: { busy: false, sent: saved, next: null, saved } } }, null];
}
