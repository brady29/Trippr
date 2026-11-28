import { describe, expect, it } from "vitest";
import type { NextToBookItem } from "../src/next-to-book";
import { buildReminders, digestText, reminderKeyExpired, unsent } from "../src/reminders";

const deadline = (date: string): NextToBookItem => ({
  kind: "deadline",
  stopId: "s1",
  title: "Free cancellation on Hotel Kyoto ends",
  reasons: ["…"],
  date,
  score: 70,
});
const toBook: NextToBookItem[] = [
  { kind: "home", title: "Flight home", reasons: ["Fixes the home date"], date: "2027-06-10", score: 50 },
  { kind: "stay", stopId: "s2", title: "Hotel in Osaka", reasons: ["3 nights from May 3"], date: "2027-05-03", score: 20 },
];

describe("buildReminders", () => {
  it("is quiet on an ordinary day", () => {
    expect(buildReminders({ today: "2027-01-10", startDate: "2027-05-01", endDate: "2027-06-10", nextToBook: toBook })).toEqual([]);
  });

  it("counts down at milestones with the top things to book", () => {
    const [r] = buildReminders({ today: "2027-04-01", startDate: "2027-05-01", endDate: null, nextToBook: toBook });
    expect(r).toMatchObject({ kind: "countdown", key: "countdown:2027-05-01:30", title: "30 days to go" });
    expect(r!.lines[1]).toBe("Flight home (Jun 10): Fixes the home date");
    // A missed milestone day still sends once, keyed to the same milestone.
    const late = buildReminders({ today: "2027-04-03", startDate: "2027-05-01", endDate: null, nextToBook: [] });
    expect(late[0]).toMatchObject({ key: "countdown:2027-05-01:30", lines: ["Everything is booked."] });
  });

  it("warns about cancellation deadlines a week, three days and a day out, and on the day", () => {
    const at = (today: string) => buildReminders({ today, startDate: "2027-09-01", endDate: null, nextToBook: [deadline("2027-03-10")] });
    expect(at("2027-03-01")).toEqual([]);
    expect(at("2027-03-03")[0]!.key).toMatch(/:7$/);
    expect(at("2027-03-03")[0]!.lines[0]).toBe("7 days left to cancel for free, then it's final.");
    expect(at("2027-03-08")[0]!.key).toMatch(/:3$/);
    expect(at("2027-03-09")[0]!.key).toMatch(/:1$/);
    const last = at("2027-03-10")[0]!;
    expect(last.title).toBe("Today is the last day to cancel for free: Hotel Kyoto");
    expect(at("2027-03-11")).toEqual([]);
  });

  it("passes on fare drops for flights still ahead", () => {
    const drop = { legId: "l1", cityName: "Beijing", departDate: "2027-05-08", pct: 18.4, priceCad: 412, previousLowCad: 503, snapshotDate: "2027-02-01" };
    const [r] = buildReminders({ today: "2027-02-01", startDate: "2027-05-01", endDate: null, nextToBook: [], priceDrops: [drop, { ...drop, legId: "old", departDate: "2027-01-01" }] });
    expect(r).toMatchObject({ kind: "price", key: "price:l1:2027-02-01", title: "The fare to Beijing fell 18%" });
  });

  it("asks people to settle up after the trip, a few times, then stops", () => {
    const at = (today: string) => buildReminders({ today, startDate: "2027-05-01", endDate: "2027-06-10", nextToBook: [], settleUp: ["Cy pays Ana 130.00 CAD"] });
    expect(at("2027-06-10")).toEqual([]);
    expect(at("2027-06-11")[0]).toMatchObject({ kind: "settle", key: "settle:2027-06-10:1" });
    expect(at("2027-06-17")[0]!.key).toBe("settle:2027-06-10:7");
    expect(at("2027-07-01")[0]!.key).toBe("settle:2027-06-10:21");
    expect(at("2027-08-01")).toEqual([]);
  });

  it("orders by urgency, skips what was sent and reads well as text", () => {
    const list = buildReminders({ today: "2027-04-01", startDate: "2027-05-01", endDate: null, nextToBook: [...toBook, deadline("2027-04-02")] });
    expect(list.map((r) => r.kind)).toEqual(["deadline", "countdown"]);
    expect(unsent(list, new Set([list[0]!.key])).map((r) => r.kind)).toEqual(["countdown"]);
    const text = digestText("Asia 2027", list, "https://example.test/trips/asia-2027");
    expect(text.split("\n")[0]).toBe("Asia 2027: today's reminders");
    expect(text).toContain("• 30 days to go");
    expect(text.endsWith("https://example.test/trips/asia-2027")).toBe(true);
    expect(reminderKeyExpired("2027-01-01T00:00:00Z", "2027-06-01")).toBe(true);
  });
});
