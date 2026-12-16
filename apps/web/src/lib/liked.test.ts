import type { StopActivity } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { likedIdeas } from "./liked";

const idea = (id: string, over: Partial<StopActivity> = {}): StopActivity =>
  ({ id, title: id, cityCode: "TYO", cityName: "Tokyo", tags: [], votes: 0, myVote: 0, commentCount: 0, plannedIn: [], planned: false, ...over }) as StopActivity;
const stop = { arrive: "2027-05-10", depart: "2027-05-14" };

describe("likedIdeas", () => {
  it("suggests what more people said yes to than no, best liked first, and leaves out what is planned", () => {
    const { top, more } = likedIdeas(
      [
        idea("split", { votes: 0, ups: 3, downs: 3 }),
        idea("planned", { votes: 5, ups: 5, planned: true }),
        idea("two", { votes: 2, ups: 2 }),
        idea("four", { votes: 4, ups: 5, downs: 1 }),
        idea("nope", { votes: -2, downs: 2 }),
        idea("unvoted"),
        idea("also two", { votes: 2, ups: 4, downs: 2 }),
      ],
      stop,
    );
    expect(top.map((t) => t.id)).toEqual(["four", "also two", "two"]);
    expect(top[0]).toEqual({ id: "four", title: "four", score: 4, yes: 5, no: 1 });
    expect(more).toBe(0);
  });

  it("keeps to the number asked for and says how many more there are", () => {
    const many = ["a", "b", "c", "d", "e"].map((id, i) => idea(id, { votes: 5 - i }));
    expect(likedIdeas(many, stop)).toMatchObject({ top: [{ id: "a" }, { id: "b" }, { id: "c" }], more: 2 });
    expect(likedIdeas(many, stop, 1)).toMatchObject({ top: [{ id: "a" }], more: 4 });
    expect(likedIdeas([], stop)).toEqual({ top: [], more: 0 });
  });

  it("leaves out an idea on a fixed date the stop isn't there for", () => {
    const { top } = likedIdeas(
      [
        idea("game during", { votes: 3, when: { on: "2027-05-13" } }),
        idea("game after", { votes: 6, when: { on: "2027-05-20" } }),
        idea("festival overlapping", { votes: 2, when: { from: "2027-05-09", to: "2027-05-11" } }),
        idea("festival before", { votes: 6, when: { from: "2027-05-01", to: "2027-05-09" } }),
        idea("weekly market", { votes: 1, when: { weekdays: [6] } }),
      ],
      stop,
    );
    expect(top.map((t) => t.id)).toEqual(["game during", "festival overlapping", "weekly market"]);
  });
});
