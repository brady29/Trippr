import { describe, expect, it } from "vitest";
import { distanceKm, faceMatrix, hidden, landPoints, legArc, legLift, lonDelta, outlineRatio, project, rotate, slerp, toLonLat, toVec, type Lens } from "./globe";

const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe("globe geometry", () => {
  it("turns the place it faces to the front of the sphere", () => {
    for (const [lon, lat] of [
      [139.69, 35.68],
      [-74, 40.7],
      [0, 0],
      [115.2, -8.65],
    ] as const) {
      const p = rotate(faceMatrix(lon, lat, 23), toVec(lon, lat));
      close(p[0], 0);
      close(p[1], 0);
      close(p[2], 1);
    }
  });

  it("round-trips a place through a vector", () => {
    const { lon, lat } = toLonLat(toVec(-122.4, 37.8));
    close(lon, -122.4, 1e-9);
    close(lat, 37.8, 1e-9);
  });

  it("draws the front of the globe at its centre and its outline at the given radius", () => {
    const lens: Lens = { cx: 400, cy: 300, radius: 200, dist: 3.4 };
    const centre = project([0, 0, 1], lens);
    close(centre.x, 400);
    close(centre.y, 300);
    // The outline is where the line of sight grazes the sphere: z = 1/dist.
    const z = 1 / lens.dist;
    const edge = project([Math.sqrt(1 - z * z), 0, z], lens);
    close(edge.x - 400, 200, 1e-9);
    expect(outlineRatio(3.4)).toBeLessThan(1);
  });

  it("hides what is behind the globe and shows what is in front of it or lifted clear", () => {
    expect(hidden([0, 0, 1], 3.4)).toBe(false);
    expect(hidden([0, 0, -1], 3.4)).toBe(true);
    expect(hidden([0.2, 0.1, -0.97], 3.4)).toBe(true);
    // Just past the limb, but lifted well off the surface: visible.
    expect(hidden([1.3, 0, 0.05], 3.4)).toBe(false);
  });

  it("measures great circles and follows them", () => {
    const tokyo = toVec(139.69, 35.68);
    const bali = toVec(115.22, -8.65);
    const km = distanceKm(tokyo, bali);
    expect(km).toBeGreaterThan(5400);
    expect(km).toBeLessThan(5700);
    const mid = slerp(tokyo, bali, 0.5);
    close(distanceKm(tokyo, mid), km / 2, 1e-6);
    expect(slerp(tokyo, bali, 0)).toEqual(tokyo);
  });

  it("lifts flights into an arc and keeps ground legs on the surface", () => {
    const a = toVec(126.98, 37.57);
    const b = toVec(116.4, 39.9);
    const flight = legArc(a, b, "flight", 10);
    const rail = legArc(a, b, "hsr", 10);
    expect(flight).toHaveLength(11);
    expect(Math.hypot(...flight[5]!)).toBeGreaterThan(1.05);
    expect(Math.hypot(...rail[5]!)).toBeLessThan(1.01);
    close(Math.hypot(...flight[0]!), 1);
  });

  it("caps how high a long haul rises", () => {
    expect(legLift("flight", 0.9)).toBeCloseTo(legLift("flight", 0.55));
    expect(legLift("flight", 0.2)).toBeLessThan(legLift("flight", 0.55));
  });

  it("turns the short way round", () => {
    expect(lonDelta(170, -170)).toBeCloseTo(20);
    expect(lonDelta(-170, 170)).toBeCloseTo(-20);
    expect(lonDelta(10, 10 + 720)).toBeCloseTo(0);
  });

  it("keeps about the land's share of an even spread of points", () => {
    const pts = landPoints(20_000);
    const share = pts.length / 3 / 20_000;
    expect(share).toBeGreaterThan(0.22);
    expect(share).toBeLessThan(0.33);
  });
});
