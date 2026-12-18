import { describe, expect, it } from "vitest";
import {
  emptyFeed,
  feedStep,
  noVotes,
  resumeOffset,
  tally,
  toggleVote,
  voteOn,
  votedSince,
  voteStep,
  wantsMore,
  type FeedEvent,
  type FeedState,
  type Vote,
  type VoteEvent,
  type VoteQueue,
  type VoteSend,
} from "./taste-feed";

describe("toggleVote", () => {
  it("votes, takes the vote back, and switches sides", () => {
    expect(toggleVote(0, 1)).toBe(1);
    expect(toggleVote(1, 1)).toBe(0);
    expect(toggleVote(1, -1)).toBe(-1);
    expect(toggleVote(-1, -1)).toBe(0);
    expect(toggleVote(-1, 1)).toBe(1);
  });
});

describe("tally", () => {
  const idea = { votes: 2, myVote: 0 as const, ups: 3, downs: 1 };

  it("adds this member's new vote to the others'", () => {
    expect(tally(idea, 0)).toEqual({ score: 2, ups: 3, downs: 1 });
    expect(tally(idea, 1)).toEqual({ score: 3, ups: 4, downs: 1 });
    expect(tally(idea, -1)).toEqual({ score: 1, ups: 3, downs: 2 });
  });

  it("takes out the vote the server already counted before adding the new one", () => {
    const voted = { votes: 3, myVote: 1 as const, ups: 4, downs: 1 };
    expect(tally(voted, 1)).toEqual({ score: 3, ups: 4, downs: 1 });
    expect(tally(voted, 0)).toEqual({ score: 2, ups: 3, downs: 1 });
    expect(tally(voted, -1)).toEqual({ score: 1, ups: 3, downs: 2 });
  });

  it("works from the net score alone when the counts are missing", () => {
    expect(tally({ votes: -2, myVote: 0 }, 1)).toEqual({ score: -1, ups: 1, downs: 2 });
  });
});

describe("resumeOffset", () => {
  it("steps back by the votes cast and a margin, never below zero", () => {
    expect(resumeOffset(30, 0)).toBe(20);
    expect(resumeOffset(30, 12)).toBe(8);
    expect(resumeOffset(5, 3)).toBe(0);
  });
});

interface Idea {
  id: string;
}
const ideas = (from: number, count: number): Idea[] => Array.from({ length: count }, (_, i) => ({ id: `idea-${from + i}` }));
const ids = (s: FeedState<Idea>) => s.items.map((a) => a.id);
const run = (s: FeedState<Idea>, ...events: FeedEvent<Idea>[]) => events.reduce(feedStep, s);
/** The feed for a city once its first page, of `count` ideas with more to come, is in. */
function opened(count: number, city: string | null = null): FeedState<Idea> {
  const asked = feedStep(emptyFeed<Idea>(), { type: "cityChanged", city });
  return feedStep(asked, { type: "pageArrived", request: asked.request, page: { items: ideas(0, count), nextOffset: count }, active: 0 });
}

describe("feedStep", () => {
  it("waits with nothing to show until it is opened, then asks for the first page", () => {
    const empty = emptyFeed<Idea>();
    expect(empty).toMatchObject({ items: [], loading: true, exhausted: false, fetch: null });
    const asked = feedStep(empty, { type: "cityChanged", city: null });
    expect(asked.fetch).toEqual({ request: 1, city: null, offset: 0 });
    expect(asked.loading).toBe(true);
  });

  it("shows the first page from its first idea", () => {
    const s = opened(30);
    expect(ids(s)).toEqual(ideas(0, 30).map((a) => a.id));
    expect(s).toMatchObject({ loading: false, exhausted: false, error: null, land: 0, fetch: null });
  });

  it("asks for more only near the end of the ideas loaded", () => {
    const s = opened(30);
    expect(wantsMore(s, 24)).toBe(false);
    expect(wantsMore(s, 25)).toBe(true);
    expect(wantsMore({ ...s, loading: true }, 29)).toBe(false);
    expect(wantsMore({ ...s, exhausted: true }, 29)).toBe(false);
    expect(wantsMore({ ...s, error: new Error("no") }, 29)).toBe(false);
    expect(wantsMore({ ...s, items: [] }, 0)).toBe(false);
  });

  it("resumes at an offset that steps back by the votes cast", () => {
    const s = opened(30);
    expect(feedStep(s, { type: "moreWanted", votedSince: 0 }).fetch).toEqual({ request: 2, city: null, offset: 20 });
    expect(feedStep(s, { type: "moreWanted", votedSince: 12 }).fetch).toEqual({ request: 2, city: null, offset: 8 });
    expect(feedStep(s, { type: "moreWanted", votedSince: 30 }).fetch).toEqual({ request: 2, city: null, offset: 0 });
  });

  it("adds only the ideas not already in the feed, and stays where the member is", () => {
    const more = feedStep(opened(30), { type: "moreWanted", votedSince: 0 });
    expect(more.loading).toBe(true);
    const s = feedStep(more, { type: "pageArrived", request: more.request, page: { items: ideas(20, 30), nextOffset: 50 }, active: 26 });
    expect(ids(s)).toEqual(ideas(0, 50).map((a) => a.id));
    expect(s).toMatchObject({ loading: false, exhausted: false, land: null });
  });

  it("lands on the first new idea when they arrive while the closing card is showing", () => {
    const more = feedStep(opened(30), { type: "moreWanted", votedSince: 0 });
    const s = feedStep(more, { type: "pageArrived", request: more.request, page: { items: ideas(20, 30), nextOffset: 50 }, active: 30 });
    expect(s.land).toBe(30);
  });

  it("ignores a page that arrives after the city changed", () => {
    const whole = feedStep(emptyFeed<Idea>(), { type: "cityChanged", city: null });
    const tokyo = feedStep(whole, { type: "cityChanged", city: "TYO" });
    expect(tokyo.fetch).toEqual({ request: 2, city: "TYO", offset: 0 });
    const late = feedStep(tokyo, { type: "pageArrived", request: whole.request, page: { items: ideas(0, 30), nextOffset: 30 }, active: 0 });
    expect(late).toBe(tokyo);
    const s = feedStep(late, { type: "pageArrived", request: tokyo.request, page: { items: ideas(100, 3), nextOffset: null }, active: 0 });
    expect(ids(s)).toEqual(["idea-100", "idea-101", "idea-102"]);
    expect(s).toMatchObject({ city: "TYO", loading: false, exhausted: true, land: 0 });
  });

  it("ignores a late page for more ideas, and a late failure, after the city changed", () => {
    const more = feedStep(opened(30), { type: "moreWanted", votedSince: 0 });
    const kyoto = feedStep(more, { type: "cityChanged", city: "KIX" });
    expect(kyoto.items).toEqual([]);
    expect(feedStep(kyoto, { type: "pageArrived", request: more.request, page: { items: ideas(20, 30), nextOffset: 50 }, active: 0 })).toBe(kyoto);
    expect(feedStep(kyoto, { type: "pageFailed", request: more.request, error: new Error("late") })).toBe(kyoto);
  });

  it("ignores the same page arriving twice", () => {
    const s = opened(30);
    expect(feedStep(s, { type: "pageArrived", request: 1, page: { items: ideas(40, 5), nextOffset: 45 }, active: 0 })).toBe(s);
  });

  it("asks for the page after one that only repeats ideas already in the feed", () => {
    const more = feedStep(opened(30), { type: "moreWanted", votedSince: 0 });
    const again = feedStep(more, { type: "pageArrived", request: more.request, page: { items: ideas(20, 10), nextOffset: 30 }, active: 29 });
    expect(again.fetch).toEqual({ request: 3, city: null, offset: 30 });
    expect(again).toMatchObject({ loading: true, exhausted: false });
    expect(again.items).toHaveLength(30);
    // The repeated page's own request is now an old one.
    expect(feedStep(again, { type: "pageArrived", request: more.request, page: { items: ideas(60, 5), nextOffset: 65 }, active: 29 })).toBe(again);
    const s = feedStep(again, { type: "pageArrived", request: again.request, page: { items: ideas(30, 30), nextOffset: 60 }, active: 29 });
    expect(s.items).toHaveLength(60);
    expect(s).toMatchObject({ loading: false, exhausted: false, fetch: null });
  });

  it("ends the feed after five pages in a row that only repeat ideas already in it", () => {
    let s = feedStep(opened(30), { type: "moreWanted", votedSince: 0 });
    const asked = [s.fetch!.offset];
    for (let i = 0; i < 5; i++) {
      s = feedStep(s, { type: "pageArrived", request: s.request, page: { items: ideas(0, 30), nextOffset: 30 * (i + 2) }, active: 29 });
      if (s.fetch) asked.push(s.fetch.offset);
    }
    expect(asked).toEqual([20, 60, 90, 120, 150]);
    expect(s).toMatchObject({ loading: false, exhausted: true, fetch: null, land: null });
    expect(s.items).toHaveLength(30);
    expect(wantsMore(s, 29)).toBe(false);
  });

  it("ends the feed on the last page, with or without new ideas on it", () => {
    const more = feedStep(opened(30), { type: "moreWanted", votedSince: 0 });
    const some = feedStep(more, { type: "pageArrived", request: more.request, page: { items: ideas(28, 4), nextOffset: null }, active: 29 });
    expect(some.items).toHaveLength(32);
    expect(some.exhausted).toBe(true);
    const none = feedStep(more, { type: "pageArrived", request: more.request, page: { items: ideas(20, 10), nextOffset: null }, active: 30 });
    expect(none.items).toHaveLength(30);
    expect(none).toMatchObject({ exhausted: true, loading: false, land: null, fetch: null });
  });

  it("is exhausted and empty when a city has no ideas left to vote on", () => {
    const asked = feedStep(emptyFeed<Idea>(), { type: "cityChanged", city: "OSA" });
    const s = feedStep(asked, { type: "pageArrived", request: asked.request, page: { items: [], nextOffset: null }, active: 0 });
    expect(s).toMatchObject({ items: [], loading: false, exhausted: true });
  });

  it("keeps the ideas it has when a page fails, and starts clean on the next city", () => {
    const more = feedStep(opened(30), { type: "moreWanted", votedSince: 0 });
    const error = new Error("offline");
    const failed = feedStep(more, { type: "pageFailed", request: more.request, error });
    expect(failed).toMatchObject({ loading: false, error, exhausted: false, fetch: null });
    expect(failed.items).toHaveLength(30);
    expect(wantsMore(failed, 29)).toBe(false);
    const next = run(failed, { type: "cityChanged", city: "TYO" });
    expect(next).toMatchObject({ items: [], loading: true, error: null, exhausted: false });
  });
});

describe("votedSince", () => {
  it("counts the ideas in the feed with a vote showing, not ones taken back or outside the feed", () => {
    expect(votedSince(ideas(0, 4), { "idea-0": 1, "idea-1": -1, "idea-2": 0, "idea-99": 1 })).toBe(2);
  });
});

describe("voteStep", () => {
  /** Plays events through the queue and collects what it asked to send. */
  function play(events: VoteEvent[], from: VoteQueue = noVotes): { q: VoteQueue; sent: VoteSend[] } {
    const sent: VoteSend[] = [];
    let q = from;
    for (const e of events) {
      const [next, send] = voteStep(q, e);
      q = next;
      if (send) sent.push(send);
    }
    return { q, sent };
  }
  const press = (id: string, value: Vote, saved: Vote = 0): VoteEvent => ({ type: "voted", id, value, saved, send: true });
  const idea = (id: string, myVote: Vote = 0) => ({ id, myVote });

  it("shows the server's vote until the member votes", () => {
    expect(voteOn(noVotes, idea("a", -1))).toBe(-1);
    expect(voteOn(noVotes, idea("a"))).toBe(0);
  });

  it("shows a vote at once and sends it", () => {
    const { q, sent } = play([press("a", 1)]);
    expect(voteOn(q, idea("a"))).toBe(1);
    expect(sent).toEqual([{ id: "a", value: 1 }]);
    const after = play([{ type: "settled", id: "a" }], q);
    expect(voteOn(after.q, idea("a"))).toBe(1);
    expect(after.sent).toEqual([]);
  });

  it("sends one vote at a time per idea: a second press waits for the first to settle", () => {
    const first = play([press("a", 1), press("a", -1)]);
    expect(voteOn(first.q, idea("a"))).toBe(-1);
    expect(first.sent).toEqual([{ id: "a", value: 1 }]);
    const second = play([{ type: "settled", id: "a" }], first.q);
    expect(second.sent).toEqual([{ id: "a", value: -1 }]);
    const done = play([{ type: "settled", id: "a" }], second.q);
    expect(done.sent).toEqual([]);
    expect(voteOn(done.q, idea("a"))).toBe(-1);
  });

  it("sends only the latest of several presses made while one is on its way", () => {
    const { q, sent } = play([press("a", 1), press("a", 0), press("a", -1), { type: "settled", id: "a" }]);
    expect(sent).toEqual([
      { id: "a", value: 1 },
      { id: "a", value: -1 },
    ]);
    expect(voteOn(q, idea("a"))).toBe(-1);
  });

  it("sends nothing more when the presses end on the vote already on its way", () => {
    const { q, sent } = play([press("a", 1), press("a", -1), press("a", 1), { type: "settled", id: "a" }]);
    expect(sent).toEqual([{ id: "a", value: 1 }]);
    expect(voteOn(q, idea("a"))).toBe(1);
    // The idea is free again: the next press goes straight out.
    expect(play([press("a", 0)], q).sent).toEqual([{ id: "a", value: 0 }]);
  });

  it("keeps each idea's vote its own when votes on two ideas settle out of order", () => {
    const { q, sent } = play([press("a", 1), press("b", -1), press("a", 0), { type: "settled", id: "b" }, { type: "settled", id: "a" }, { type: "settled", id: "a" }]);
    expect(sent).toEqual([
      { id: "a", value: 1 },
      { id: "b", value: -1 },
      { id: "a", value: 0 },
    ]);
    expect(voteOn(q, idea("a"))).toBe(0);
    expect(voteOn(q, idea("b"))).toBe(-1);
  });

  it("undoes a vote: taken back while it is on its way, the take-back follows it", () => {
    const { q, sent } = play([press("a", 1), press("a", toggleVote(1, 1)), { type: "settled", id: "a" }, { type: "settled", id: "a" }]);
    expect(sent).toEqual([
      { id: "a", value: 1 },
      { id: "a", value: 0 },
    ]);
    expect(voteOn(q, idea("a"))).toBe(0);
  });

  it("undoes a settled vote with one more send", () => {
    const { q, sent } = play([press("a", -1), { type: "settled", id: "a" }, press("a", 0)]);
    expect(sent).toEqual([
      { id: "a", value: -1 },
      { id: "a", value: 0 },
    ]);
    expect(voteOn(q, idea("a", 0))).toBe(0);
  });

  it("goes back to the vote the idea loaded with when the server refuses", () => {
    const { q, sent } = play([press("a", -1, 1), { type: "failed", id: "a" }]);
    expect(sent).toEqual([{ id: "a", value: -1 }]);
    expect(voteOn(q, idea("a", 1))).toBe(1);
  });

  it("goes back to the last vote the server accepted when a later one is refused", () => {
    const { q } = play([press("a", 1), { type: "settled", id: "a" }, press("a", -1), { type: "failed", id: "a" }]);
    expect(voteOn(q, idea("a"))).toBe(1);
    // And the idea can be voted on again.
    expect(play([press("a", -1)], q).sent).toEqual([{ id: "a", value: -1 }]);
  });

  it("keeps a press made behind a refused vote, and sends it", () => {
    const { q, sent } = play([press("a", 1), press("a", -1), { type: "failed", id: "a" }]);
    expect(voteOn(q, idea("a"))).toBe(-1);
    expect(sent).toEqual([
      { id: "a", value: 1 },
      { id: "a", value: -1 },
    ]);
  });

  it("sends nothing when the press behind a refused vote is what the server already has", () => {
    const { q, sent } = play([press("a", 1), press("a", 0), { type: "failed", id: "a" }]);
    expect(sent).toEqual([{ id: "a", value: 1 }]);
    expect(voteOn(q, idea("a"))).toBe(0);
  });

  it("shows a vote without sending it for the read-only demo account", () => {
    const { q, sent } = play([{ type: "voted", id: "a", value: 1, saved: 0, send: false }]);
    expect(sent).toEqual([]);
    expect(voteOn(q, idea("a"))).toBe(1);
    expect(votedSince([{ id: "a" }], q.shown)).toBe(1);
  });

  it("ignores a result for an idea with nothing on its way", () => {
    expect(voteStep(noVotes, { type: "settled", id: "a" })).toEqual([noVotes, null]);
    expect(voteStep(noVotes, { type: "failed", id: "a" })).toEqual([noVotes, null]);
  });
});
