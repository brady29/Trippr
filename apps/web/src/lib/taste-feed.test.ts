import { describe, expect, it } from "vitest";
import { resumeOffset, tally, toggleVote } from "./taste-feed";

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
