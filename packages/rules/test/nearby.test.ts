import { describe, expect, it } from "vitest";
import {
  distanceLabel,
  goLinks,
  nearbyRadius,
  openNow,
  rankNearby,
  timeFit,
  walkingMinutes,
  type NearbyCandidate,
  type NearbyContext,
} from "../src/nearby";
import { friendlyTime, openState, parseOpeningHours } from "../src/opening-hours";

const at = (hh: number, mm = 0) => hh * 60 + mm;
// 2027-04-06 is a Tuesday; 2027-04-10 a Saturday.
const TUESDAY = "2027-04-06";
const SATURDAY = "2027-04-10";

describe("opening hours", () => {
  it("reads 24/7 and a time range for every day", () => {
    expect(openState(parseOpeningHours("24/7")!, 2, at(3))).toEqual({ open: true, until: null });
    const daily = parseOpeningHours("09:00-18:00")!;
    for (let d = 0; d < 7; d++) expect(daily.days[d]).toEqual([[at(9), at(18)]]);
    expect(openState(daily, 2, at(17, 59))).toEqual({ open: true, until: at(18) });
    expect(openState(daily, 2, at(18))).toEqual({ open: false, opensAt: null });
    expect(openState(daily, 2, at(7))).toEqual({ open: false, opensAt: at(9) });
  });

  it("reads day ranges, lists, off days and later rules replacing earlier ones", () => {
    const h = parseOpeningHours("Mo-Fr 09:00-17:00; Sa 10:00-14:00; We off")!;
    expect(h.days[1]).toEqual([[at(9), at(17)]]);
    expect(h.days[3]).toEqual([]); // Wednesday off
    expect(h.days[6]).toEqual([[at(10), at(14)]]);
    expect(h.days[0]).toEqual([]); // Sunday never mentioned: closed
    const split = parseOpeningHours("Mo,We,Fr 10:00-12:00, 14:00-18:00")!;
    expect(split.days[1]).toEqual([[at(10), at(12)], [at(14), at(18)]]);
    expect(split.days[2]).toEqual([]);
    expect(openState(split, 1, at(13))).toEqual({ open: false, opensAt: at(14) });
  });

  it("adds a rule after a comma before days, and wraps a day range through the weekend", () => {
    const h = parseOpeningHours("Mo-Fr 09:00-17:00, Sa 10:00-12:00")!;
    expect(h.days[6]).toEqual([[at(10), at(12)]]);
    expect(h.days[5]).toEqual([[at(9), at(17)]]);
    const wrap = parseOpeningHours("Fr-Mo 11:00-15:00")!;
    expect([0, 1, 5, 6].map((d) => wrap.days[d]!.length)).toEqual([1, 1, 1, 1]);
    expect([2, 3, 4].map((d) => wrap.days[d]!.length)).toEqual([0, 0, 0]);
  });

  it("knows a bar is still open after midnight", () => {
    const bar = parseOpeningHours("Mo-Sa 18:00-02:00")!;
    expect(openState(bar, 5, at(23))).toEqual({ open: true, until: at(2) }); // Friday night
    expect(openState(bar, 6, at(1))).toEqual({ open: true, until: at(2) }); // early Saturday, from Friday
    expect(openState(bar, 1, at(1))).toEqual({ open: false, opensAt: at(18) }); // Sunday night is closed
  });

  it("says when a place open to midnight really closes", () => {
    const h = parseOpeningHours("Mo-Su 10:00-24:00")!;
    expect(openState(h, 2, at(23))).toEqual({ open: true, until: 0 });
    const late = parseOpeningHours("Mo-Su 00:00-03:00, Mo-Su 18:00-24:00")!;
    expect(openState(late, 2, at(23))).toEqual({ open: true, until: at(3) });
  });

  it("skips holiday rules and open ends, and gives up on forms it doesn't read", () => {
    expect(parseOpeningHours("Tu-Su 10:00-18:00; PH off")!.days[0]).toEqual([[at(10), at(18)]]);
    expect(parseOpeningHours("Mo-Fr 10:00+")!.days[1]).toEqual([[at(10), 1440]]);
    expect(parseOpeningHours('Mo-Fr 09:00-17:00 "by appointment"')!.days[2]).toEqual([[at(9), at(17)]]);
    for (const text of ["Apr-Oct Mo-Su 09:00-18:00", "sunrise-sunset", "Mo-Fr", "open sometimes", "", null, "Mo-Fr 9-5"]) {
      expect(parseOpeningHours(text), String(text)).toBeNull();
    }
  });

  it("writes times the way people say them", () => {
    expect(friendlyTime(at(23))).toBe("11 pm");
    expect(friendlyTime(at(9, 30))).toBe("9:30 am");
    expect(friendlyTime(at(12))).toBe("noon");
    expect(friendlyTime(0)).toBe("midnight");
    expect(friendlyTime(1440)).toBe("midnight");
  });
});

describe("open now", () => {
  it("is closed outside a fixed date or weekday, and unknown without hours", () => {
    expect(openNow({ when: { weekdays: [6] } }, TUESDAY, at(12))).toEqual({ state: "closed", opensAt: null });
    expect(openNow({ when: { weekdays: [6] } }, SATURDAY, at(12))).toEqual({ state: "unknown" });
    expect(openNow({ when: { on: TUESDAY }, openingHours: "18:00-22:00" }, TUESDAY, at(19))).toEqual({ state: "open", until: at(22) });
    expect(openNow({ when: { from: "2027-05-01", to: "2027-05-05" } }, TUESDAY, at(12))).toEqual({ state: "closed", opensAt: null });
    expect(openNow({}, TUESDAY, at(12))).toEqual({ state: "unknown" });
    expect(openNow({ openingHours: "Mo off; Tu-Su 09:00-17:00" }, TUESDAY, at(8))).toEqual({ state: "closed", opensAt: at(9) });
  });
});

describe("walking", () => {
  it("walks at 4.5 km/h plus 20%, at least a minute", () => {
    expect(walkingMinutes(1.5)).toBe(24);
    expect(walkingMinutes(0.75)).toBe(12);
    expect(walkingMinutes(0.01)).toBe(1);
    expect(walkingMinutes(5)).toBe(80);
  });

  it("labels distances in metres, then kilometres", () => {
    expect(distanceLabel(0.347)).toBe("350 m");
    expect(distanceLabel(0.001)).toBe("10 m");
    expect(distanceLabel(1.26)).toBe("1.3 km");
  });
});

describe("time of day", () => {
  it("puts food at meal times, bars after 8 pm and sights in daylight", () => {
    expect(timeFit({ category: "restaurant" }, at(12, 30))).toEqual({ score: 1, reason: "Good for lunch" });
    expect(timeFit({ category: "restaurant" }, at(19))).toEqual({ score: 1, reason: "Good for dinner" });
    expect(timeFit({ category: "restaurant" }, at(16)).score).toBeLessThan(0.5);
    expect(timeFit({ category: "bar" }, at(22))).toEqual({ score: 1, reason: "Good for a drink tonight" });
    expect(timeFit({ category: "bar" }, at(10)).score).toBe(0);
    expect(timeFit({ category: "museum" }, at(11)).score).toBeGreaterThan(timeFit({ category: "museum" }, at(22)).score);
    expect(timeFit({ tags: ["food"] }, at(12)).reason).toBe("Good for lunch");
  });

  it("follows the enrichment's best time", () => {
    expect(timeFit({ category: "viewpoint", bestTime: "evening" }, at(19))).toEqual({ score: 1, reason: "Best in the evening" });
    expect(timeFit({ category: "viewpoint", bestTime: "evening" }, at(10)).score).toBeCloseTo(0.63);
    expect(timeFit({ category: "bar", bestTime: "night" }, at(1)).score).toBe(1);
  });
});

const place = (id: string, over: Partial<NearbyCandidate> = {}): NearbyCandidate => ({
  id,
  distanceKm: 0.5,
  category: "museum",
  tags: ["culture"],
  myVote: 0,
  ups: 0,
  downs: 0,
  onList: false,
  ...over,
});
const noon: NearbyContext = { date: TUESDAY, minute: at(12), rainSoon: false };

describe("ranking", () => {
  it("puts open places before closed ones, and leaves out places you voted down", () => {
    const ranked = rankNearby(
      [place("closed", { openingHours: "18:00-22:00", distanceKm: 0.1 }), place("open", { openingHours: "09:00-17:00", distanceKm: 1 }), place("down", { myVote: -1 })],
      noon,
      1.5,
    );
    expect(ranked.map((r) => r.id)).toEqual(["open", "closed"]);
    expect(ranked[0]!.why).toBe("Open until 5 pm");
    expect(ranked[1]!.why).toBe("Closed now, opens at 6 pm");
  });

  it("puts ideas already in the trip and your votes first, and says why", () => {
    const ranked = rankNearby([place("a", { distanceKm: 0.1 }), place("listed", { onList: true, distanceKm: 1.2 }), place("mine", { myVote: 1, ups: 1, openingHours: "10:00-23:00", distanceKm: 1.4 })], noon, 1.5);
    expect(ranked.map((r) => r.id)).toEqual(["mine", "listed", "a"]);
    expect(ranked[0]!.why).toBe("You voted it up · open until 11 pm");
  });

  it("fits the time of day: food at lunch, bars at night", () => {
    const candidates = [place("ramen", { category: "restaurant", tags: ["food"] }), place("bar", { category: "bar", tags: ["food"] })];
    expect(rankNearby(candidates, noon, 1.5).map((r) => r.id)).toEqual(["ramen", "bar"]);
    expect(rankNearby(candidates, { ...noon, minute: at(22, 30) }, 1.5).map((r) => r.id)).toEqual(["bar", "ramen"]);
    expect(rankNearby(candidates, noon, 1.5)[0]!.why).toBe("Good for lunch");
  });

  it("puts indoor places first when rain is on the way", () => {
    const candidates = [place("park", { category: "park_garden", indoor: false, distanceKm: 0.2 }), place("museum", { indoor: true, distanceKm: 0.9 })];
    expect(rankNearby(candidates, noon, 1.5)[0]!.id).toBe("park");
    const wet = rankNearby(candidates, { ...noon, rainSoon: true }, 1.5);
    expect(wet[0]!.id).toBe("museum");
    expect(wet[0]!.why).toBe("Indoors, and rain is on the way");
  });

  it("uses the group's votes and your taste", () => {
    const candidates = [place("plain", { distanceKm: 0.1 }), place("group", { ups: 3, distanceKm: 0.8 }), place("cafe", { category: "cafe", distanceKm: 0.8 })];
    const ranked = rankNearby(candidates, { ...noon, likedCategories: new Set(["cafe"]) }, 1.5);
    expect(ranked[0]!.id).toBe("group");
    expect(ranked[0]!.why).toBe("3 of the group voted it up");
    expect(ranked.find((r) => r.id === "cafe")!.why).toBe("You liked other cafes");
    const tasted = rankNearby([place("x", { distanceKm: 0.1 }), place("y", { tags: ["nature"], distanceKm: 0.2 })], { ...noon, tasteTags: new Set(["nature"]) }, 1.5);
    expect(tasted[0]!.id).toBe("y");
  });

  it("breaks ties by distance and gives walking minutes", () => {
    const ranked = rankNearby([place("far", { distanceKm: 1.2 }), place("near", { distanceKm: 0.3 })], noon, 1.5);
    expect(ranked.map((r) => [r.id, r.walkMin])).toEqual([
      ["near", 5],
      ["far", 20],
    ]);
    expect(ranked[1]!.why).toBe("Close by");
  });

  it("widens to 5 km when fewer than 3 places are within 1.5 km", () => {
    expect(nearbyRadius([{ distanceKm: 0.2, myVote: 0 }, { distanceKm: 1, myVote: 0 }, { distanceKm: 1.4, myVote: 0 }])).toBe(1.5);
    expect(nearbyRadius([{ distanceKm: 0.2, myVote: 0 }, { distanceKm: 1, myVote: -1 }, { distanceKm: 3, myVote: 0 }])).toBe(5);
  });
});

describe("go links", () => {
  it("asks Google and Apple Maps for walking directions, without your location", () => {
    const links = goLinks({ title: "Ichiran Ramen", lat: 35.659, lon: 139.7, countryIso: "JP" });
    expect(links.map((l) => l.kind)).toEqual(["google-maps", "apple-maps"]);
    expect(links[0]!.url).toBe("https://www.google.com/maps/dir/?api=1&destination=35.659%2C139.7&travelmode=walking");
    expect(links[1]!.url).toBe("https://maps.apple.com/?daddr=35.659%2C139.7&dirflg=w&q=Ichiran+Ramen");
  });

  it("uses Amap in mainland China", () => {
    const links = goLinks({ title: "Kuanzhai Alley", lat: 30.664, lon: 104.054, countryIso: "CN" });
    expect(links.map((l) => l.kind)).toEqual(["amap", "apple-maps"]);
    expect(links[0]!.url).toBe("https://uri.amap.com/navigation?to=104.054%2C30.664%2CKuanzhai+Alley&mode=walk&coordinate=wgs84&callnative=1&src=gadaboo");
  });
});
