import { describe, expect, it } from "vitest";
import { initialView, WORLD_VIEW } from "./map-view";

describe("where a map opens", () => {
  it("frames the trip's stops wherever they are", () => {
    // Paris, Rome, Barcelona: Europe, not East Asia.
    expect(initialView([[2.35, 48.85], [12.51, 41.89], [2.16, 41.39]])).toEqual({ bounds: [[2.16, 41.39], [12.51, 48.85]], padding: 48, maxZoom: 6 });
    expect(initialView([[-74.0, 40.71]])).toEqual({ center: [-74.0, 40.71], zoom: 5 });
  });

  it("shows the whole world with no stops, and ignores points that aren't on the map", () => {
    expect(initialView([])).toBe(WORLD_VIEW);
    expect(initialView([[Number.NaN, 0], [200, 10]])).toBe(WORLD_VIEW);
  });
});
