import { describe, expect, it } from "vitest";
import { arcLength, arcOver, arcPath, fitProjection, isLand, labelPlan, landDots, legCuts, nearLon, vehicleKind, vehicleSteps } from "./map";

describe("the land grid", () => {
  it("knows land from sea", () => {
    expect(isLand(139.69, 35.68)).toBe(true); // Tokyo
    expect(isLand(100.5, 13.76)).toBe(true); // Bangkok
    expect(isLand(-0.13, 51.5)).toBe(true); // London
    expect(isLand(150, 30)).toBe(false); // Pacific
    expect(isLand(-30, 30)).toBe(false); // Atlantic
    expect(isLand(0, -75)).toBe(false); // outside the grid
    expect(isLand(180, 0)).toBe(isLand(-180, 0));
  });
});

describe("fitting the map around a route", () => {
  const stops = [
    { lon: 139.69, lat: 35.68 },
    { lon: 115.22, lat: -8.65 },
  ];

  it("keeps every stop inside the box, clear of the insets", () => {
    const p = fitProjection(stops, 360, 280, { insetTop: 20, insetBottom: 50 });
    for (const s of stops) {
      const { x, y } = p.project(s);
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(360);
      expect(y).toBeGreaterThan(20);
      expect(y).toBeLessThan(230);
    }
  });

  it("goes back from screen to the same place", () => {
    const p = fitProjection(stops, 360, 280);
    const back = p.unproject(p.project({ lon: 120, lat: 10 }));
    expect(back.lon).toBeCloseTo(120, 6);
    expect(back.lat).toBeCloseTo(10, 6);
  });

  it("shows an area around a single stop", () => {
    const p = fitProjection([{ lon: 135.77, lat: 35.01 }], 300, 200);
    expect(p.scale).toBeLessThan(60);
    expect(p.project({ lon: 135.77, lat: 35.01 })).toEqual({ x: 150, y: 100 });
  });

  it("lays out dots on land only, brighter near a stop", () => {
    const p = fitProjection(stops, 360, 280);
    const tokyo = p.project(stops[0]!);
    const dots = landDots(p, 360, 280, 6, [tokyo]);
    expect(dots.length).toBeGreaterThan(200);
    expect(dots.every((d) => isLand(p.unproject(d).lon, p.unproject(d).lat))).toBe(true);
    const near = dots.filter((d) => Math.hypot(d.x - tokyo.x, d.y - tokyo.y) < 10);
    expect(Math.max(...near.map((d) => d.glow))).toBeGreaterThan(0.8);
  });
});

describe("arcs and labels", () => {
  it("bows flights more than trains", () => {
    const ctrl = (d: string) => Number(d.split("Q")[1]!.trim().split(" ")[1]);
    const a = { x: 0, y: 100 };
    const b = { x: 200, y: 100 };
    expect(ctrl(arcPath(a, b, "flight"))).toBeLessThan(ctrl(arcPath(a, b, "train")));
    expect(ctrl(arcPath(a, b, "train"))).toBeLessThan(100);
  });

  it("labels the start and end, and skips stops crowded against others", () => {
    const plan = labelPlan([
      { x: 0, y: 100 },
      { x: 10, y: 100 },
      { x: 100, y: 100 },
      { x: 105, y: 102 },
    ]);
    expect(plan.map((p) => p.show)).toEqual([true, false, false, true]);
    expect(labelPlan([{ x: 50, y: 10 }])[0]!.above).toBe(false);
  });
});

describe("what travels each leg", () => {
  it("measures an arc: a straight one is its distance, a bowed one a little more", () => {
    expect(arcLength("M0 0 Q50 0 100 0")).toBeCloseTo(100, 5);
    const bowed = arcLength(arcPath({ x: 0, y: 0 }, { x: 100, y: 0 }, "flight"));
    expect(bowed).toBeGreaterThan(100);
    expect(bowed).toBeLessThan(115);
    expect(arcLength("nonsense")).toBe(0);
  });

  it("says where each leg starts along the lap, by length", () => {
    expect(legCuts(["M0 0 Q50 0 100 0", "M100 0 Q250 0 400 0"])).toEqual([0, 0.25]);
    expect(legCuts([])).toEqual([]);
    expect(legCuts(["M0 0 Q0 0 0 0", "M0 0 Q0 0 0 0"])).toEqual([0, 0.5]);
  });

  it("an arc on its own bulges up the screen whichever way it runs, and still runs from a to b", () => {
    const a = { x: 400, y: 100 };
    const b = { x: 100, y: 120 };
    const west = arcOver(a, b, "flight");
    const [ax, ay, , cy, bx, by] = west.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    expect([ax, ay, bx, by]).toEqual([400, 100, 100, 120]);
    expect(cy!).toBeLessThan(100);
    expect(arcOver(b, a, "flight")).toBe(arcPath(b, a, "flight"));
  });

  it("takes the short way round the world", () => {
    // Toronto seen from Tokyo is 141 degrees east across the Pacific, not 219 west.
    expect(nearLon(-79.4, 139.7)).toBeCloseTo(280.6, 5);
    expect(nearLon(139.7, -79.4)).toBeCloseTo(-220.3, 5);
    expect(nearLon(2.35, -0.13)).toBe(2.35);
  });

  it("picks the vehicle by how a leg is travelled", () => {
    expect(["flight", "hsr", "train", "maglev", "road", "boat", undefined, "teleport"].map((m) => vehicleKind(m))).toEqual(["plane", "train", "train", "train", "bus", "ferry", "plane", "plane"]);
  });

  it("shows each vehicle only on its own legs, merging neighbours", () => {
    const kinds = ["plane", "train", "train", "ferry", "plane"] as const;
    const cuts = [0, 0.2, 0.4, 0.6, 0.8];
    expect(vehicleSteps([...kinds], cuts, "plane")).toEqual({ values: "1;0;1;1", keyTimes: "0;0.2;0.8;1" });
    expect(vehicleSteps([...kinds], cuts, "train")).toEqual({ values: "0;1;0;0", keyTimes: "0;0.2;0.6;1" });
    expect(vehicleSteps([...kinds], cuts, "ferry")).toEqual({ values: "0;1;0;0", keyTimes: "0;0.6;0.8;1" });
    expect(vehicleSteps([...kinds], cuts, "bus")).toEqual({ values: "0;0", keyTimes: "0;1" });
    expect(vehicleSteps(["plane"], [0], "plane")).toEqual({ values: "1;1", keyTimes: "0;1" });
    expect(vehicleSteps([], [], "plane")).toEqual({ values: "0;0", keyTimes: "0;1" });
  });
});
