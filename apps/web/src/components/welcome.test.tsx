import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STAMPS } from "./passport-stamps";
import { SAMPLE, stampSpots, Welcome } from "./welcome";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("welcome page stamps", () => {
  it("has a passport stamp drawn for every stop of the sample trip", () => {
    const missing = SAMPLE.filter((s) => !STAMPS[s.code]).map((s) => s.code);
    expect(missing).toEqual([]);
  });

  it("finds a spot for every stamp, however many a card has", () => {
    for (let n = 1; n <= 7; n++) {
      const spots = stampSpots(n);
      expect(spots).toHaveLength(n);
      for (const s of spots) {
        expect(s.x).toBeGreaterThanOrEqual(0);
        expect(s.x + s.w).toBeLessThanOrEqual(100.001);
      }
    }
  });

  it("shows the stamps where they lie when there is no canvas to draw the globe on", () => {
    // jsdom has no 2D canvas, so the globe can't start; its getContext only complains on the console.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <Welcome>
        <p>Sign in</p>
      </Welcome>,
    );
    expect(screen.getByRole("region", { name: "What Gadaboo does" })).toBeTruthy();
    const cards = container.querySelectorAll("[data-stamp-card]");
    expect(cards).toHaveLength(4);
    cards.forEach((card) => expect(card.hasAttribute("data-stamped")).toBe(true));
    // One stamp for each stop, spread over the four cards.
    expect(container.querySelectorAll(".stamp")).toHaveLength(SAMPLE.length);
  });
});
