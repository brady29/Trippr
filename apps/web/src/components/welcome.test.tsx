import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STAMPS } from "./passport-stamps";
import { flightPlan, planRoute, SAMPLE, stampCodes, stampSpots, Welcome } from "./welcome";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const toronto = { code: "YYZ", name: "Toronto", lat: 43.71, lon: -79.4 };

describe("the welcome globe's route", () => {
  it("is the sample trip until someone says where they are based", () => {
    expect(planRoute(null)).toBe(SAMPLE);
    expect(flightPlan(null)).toMatchObject({ legs: SAMPLE.length - 1, fromHome: false });
  });

  it("starts and ends at home, going west round the world", () => {
    const stops = planRoute(toronto);
    expect(stops.map((s) => s.code)).toEqual(["YYZ", "MEX", "TYO", "BJS", "SIN", "DXB", "ROM", "LON", "NYC", "YYZ"]);
    // Home is drawn once: the stop it lands back on has no dot or label of its own.
    expect(stops[0]!.label).toBeUndefined();
    expect(stops.at(-1)!.label).toBe(false);
    expect(stops.slice(1).every((s) => s.mode === "flight")).toBe(true);
    const plan = flightPlan(toronto);
    expect(plan).toMatchObject({ legs: 9, fromHome: true });
    expect(plan.totalKm).toBeGreaterThan(35_000);
  });

  it("doesn't fly to a sample city that is home", () => {
    const stops = planRoute({ code: "LHR", name: "London", lat: 51.51, lon: -0.13 });
    expect(stops.map((s) => s.code)).toEqual(["LHR", "NYC", "MEX", "TYO", "BJS", "SIN", "DXB", "ROM", "LHR"]);
  });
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

  it("shares the route's countries between the cards, in the order they are flown, and never stamps home", () => {
    const sample = stampCodes(flightPlan(null), 3);
    expect(sample.flat()).toEqual(SAMPLE.map((s) => s.code));
    expect(sample.every((codes) => codes.length >= 2)).toBe(true);
    const fromHome = stampCodes(flightPlan(toronto), 3);
    expect(fromHome).toEqual([
      ["MEX", "TYO", "BJS"],
      ["SIN", "DXB", "ROM"],
      ["LON", "NYC"],
    ]);
  });
});

describe("the welcome page", () => {
  const page = () => {
    // jsdom has no 2D canvas, so the globe can't start; its getContext only complains on the console.
    vi.spyOn(console, "error").mockImplementation(() => {});
    return render(
      <Welcome signIn={<a href="#sign-in">Sign in</a>}>
        <p>Account card</p>
      </Welcome>,
    );
  };

  it("starts signing up on the first screen, with where you are based", () => {
    page();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/Plan the big trip with your whole group/);
    const first = screen.getByTestId("welcome-sign-up");
    expect(first.textContent).toMatch(/Step 1 of 5/);
    expect(screen.getByRole("combobox", { name: "Based out of" })).toBeTruthy();
    // Someone coming back can sign in without answering anything.
    expect(screen.getByTestId("welcome-returning").textContent).toMatch(/Been here before\? Sign in/);
  });

  it("opens the sample trip's page from the first screen, before any question", () => {
    page();
    const sample = screen.getByTestId("welcome-sample");
    expect(sample.getAttribute("href")).toBe("/sample");
    expect(sample.textContent).toMatch(/Look around a sample trip/);
    // Above the first question, so it is on the first screen.
    expect(sample.compareDocumentPosition(screen.getByTestId("welcome-sign-up")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("asks one thing a step, and ends at the account card", () => {
    page();
    expect(screen.getByRole("region", { name: "Set up your first trip" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Places the group wants to go" })).toBeTruthy();
    expect(screen.getByLabelText("Leaving on")).toBeTruthy();
    expect(screen.getByLabelText("People going, counting you")).toBeTruthy();
    for (const n of [2, 3, 4, 5]) expect(screen.getByTestId(`step-label-${n}`).textContent).toMatch(new RegExp(`Step ${n} of 5`));
    expect(screen.getByTestId("welcome-sign-in").textContent).toBe("Account card");
    // The boarding pass is gone; the departures board stays.
    expect(screen.queryByText(/boarding pass/i)).toBeNull();
    expect(screen.getByTestId("departures-board")).toBeTruthy();
  });

  it("shows the stamps where they lie when there is no canvas to draw the globe on", () => {
    const { container } = page();
    const cards = container.querySelectorAll("[data-stamp-card]");
    expect(cards).toHaveLength(3);
    cards.forEach((card) => expect(card.hasAttribute("data-stamped")).toBe(true));
    // One stamp for each stop, spread over the cards' passport pages.
    expect(container.querySelectorAll(".stamp")).toHaveLength(SAMPLE.length);
    expect(screen.getAllByTestId("passport-spread")).toHaveLength(3);
  });
});
