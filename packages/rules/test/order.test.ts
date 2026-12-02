import { describe, expect, it } from "vitest";
import { bestOrder, bestOrderBy, bestOrderByTime, travelTimes, type MatrixLink, type OrderStop } from "../src/order";
import type { PlaceFacts } from "../src/travel";

const place = (code: string, countryIso: string, lat: number, lon: number, has: Partial<PlaceFacts> = {}): PlaceFacts => ({
  code,
  name: code,
  countryIso,
  lat,
  lon,
  airport: true,
  hsr: false,
  rail: false,
  ...has,
});

// Beijing, Xi'an and Shanghai are joined by high-speed rail; Tokyo is across the sea.
const BJS = place("BJS", "CN", 39.9, 116.4, { hsr: true, rail: true });
const SIA = place("SIA", "CN", 34.3, 108.9, { hsr: true, rail: true });
const SHA = place("SHA", "CN", 31.2, 121.5, { hsr: true, rail: true });
const TYO = place("TYO", "JP", 35.7, 139.7, { hsr: true, rail: true });
const stop = (p: PlaceFacts): OrderStop => ({ id: `s-${p.code}`, lat: p.lat, lon: p.lon, code: p.code });

describe("bestOrderBy", () => {
  it("keeps the first stop and finds the cheapest order for any cost", () => {
    const pts = [
      { id: "a", x: 0 },
      { id: "c", x: 2 },
      { id: "b", x: 1 },
      { id: "d", x: 3 },
    ];
    const r = bestOrderBy(pts, (p, q) => Math.abs(p.x - q.x));
    expect(r.ids).toEqual(["a", "b", "c", "d"]);
    expect(r.cost).toBe(3);
    expect(r.currentCost).toBe(5);
  });

  it("never suggests an order the caller rules out", () => {
    const pts = [
      { id: "a", x: 0 },
      { id: "c", x: 2 },
      { id: "b", x: 1 },
    ];
    const r = bestOrderBy(pts, (p, q) => Math.abs(p.x - q.x), (ids) => ids[1] !== "b");
    expect(r.ids).toEqual(["a", "c", "b"]);
  });

  it("uses 2-opt above eight stops and still improves", () => {
    const xs = [0, 9, 1, 8, 2, 7, 3, 6, 4, 5];
    const pts = xs.map((x) => ({ id: String(x), x }));
    const r = bestOrderBy(pts, (p, q) => Math.abs(p.x - q.x));
    expect(r.cost).toBeLessThan(r.currentCost);
    expect(r.cost).toBe(9);
  });
});

describe("local search seeds", () => {
  it("starts from a seed as well as the current order and keeps the better answer", () => {
    // A cost where the current order's neighbourhood is a trap but the seed is optimal.
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    const pos = new Map(["a", "j", "b", "i", "c", "h", "d", "g", "e", "f"].map((id, i) => [id, i]));
    const pts = ids.map((id) => ({ id }));
    const cost = (p: { id: string }, q: { id: string }) => Math.abs(pos.get(p.id)! - pos.get(q.id)!) ** 2;
    const seed = ["a", "j", "b", "i", "c", "h", "d", "g", "e", "f"];
    const r = bestOrderBy(pts, cost, () => true, [seed]);
    expect(r.cost).toBe(9);
    // A seed that doesn't start at the first stop, or misses one, is ignored.
    expect(() => bestOrderBy(pts, cost, () => true, [["j", ...ids.slice(1, 9), "a"], ["a"]])).not.toThrow();
  });
});

describe("travel times", () => {
  it("prefers a stored link and knows it is stored", () => {
    const links: MatrixLink[] = [{ from: "BJS", to: "SIA", mode: "hsr", minutes: 200 }];
    const time = travelTimes([BJS, SIA, SHA], links);
    expect(time("BJS", "SIA")).toEqual({ minutes: expect.any(Number), source: "stored" });
    // Either direction.
    expect(time("SIA", "BJS")?.source).toBe("stored");
    expect(time("BJS", "SHA")?.source).toBe("estimate");
    expect(time("BJS", "BJS")).toEqual({ minutes: 0, source: "stored" });
    expect(time("BJS", "XXX")).toBeNull();
  });

  it("falls back to a slow crawl where nothing connects two places", () => {
    const a = place("AAA", "MV", 4, 73, { airport: false });
    const b = place("BBB", "LK", 7, 80, { airport: false });
    expect(travelTimes([a, b], [])("AAA", "BBB")?.source).toBe("distance");
  });

  it("orders by door-to-door time, which can differ from the straight line", () => {
    // By distance alone, Beijing -> Shanghai -> Xi'an and Beijing -> Xi'an -> Shanghai are close;
    // a fast stored link makes Xi'an first clearly quicker.
    const links: MatrixLink[] = [
      { from: "BJS", to: "SIA", mode: "hsr", minutes: 240 },
      { from: "SIA", to: "SHA", mode: "hsr", minutes: 300 },
      { from: "SHA", to: "TYO", mode: "flight", minutes: 180 },
    ];
    const stops = [BJS, SHA, TYO, SIA].map(stop);
    const time = travelTimes([BJS, SIA, SHA, TYO], links);
    const r = bestOrderByTime(stops, time);
    expect(r.ids).toEqual(["s-BJS", "s-SIA", "s-SHA", "s-TYO"]);
    expect(r.minutes).toBeLessThan(r.currentMinutes);
    expect(r.storedLegs).toBeGreaterThanOrEqual(1);
    expect(r.km).toBeGreaterThan(0);
    // The distance-only answer is still available.
    expect(bestOrder(stops).ids[0]).toBe("s-BJS");
  });
});
