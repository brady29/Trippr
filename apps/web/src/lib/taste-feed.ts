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
