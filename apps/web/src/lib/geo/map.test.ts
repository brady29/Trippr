import { describe, expect, it } from "vitest";
import { arcPath, fitProjection, isLand, labelPlan, landDots } from "./map";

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
