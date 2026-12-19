import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { completionOf, suggestedDates } from "./signup-steps";
import { flightPlan, planRoute, SAMPLE, stepProgress, stepStop, Welcome } from "./welcome";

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

describe("the welcome page's stops", () => {
  it("asks each question at its own stop, flying forward round the world", () => {
    for (const home of [null, toronto]) {
      const plan = flightPlan(home);
      const at = [0, 1, 2, 3, 4].map((step) => stepProgress(step, plan.legs));
      expect(at[0]).toBe(0);
      expect(at[4]).toBe(1);
      for (let i = 1; i < at.length; i++) expect(at[i]!).toBeGreaterThan(at[i - 1]!);
      // The middle three are cities on the route, all different, and none of them home.
      const middle = [1, 2, 3].map((step) => stepStop(step, plan).code);
      expect(new Set(middle).size).toBe(3);
      if (home) expect(middle).not.toContain("YYZ");
    }
  });

  it("dates its first and last questions from home", () => {
    const plan = flightPlan(toronto);
    expect(stepStop(0, plan).code).toBe("YYZ");
    expect(stepStop(4, plan).code).toBe("YYZ");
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
  const next = () => fireEvent.click(screen.getByRole("button", { name: /^(Next|Last: your account)$/ }));

  it("starts signing up on the first screen, with where you are based, and numbers no steps", () => {
    page();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/Plan the big trip with your whole group/);
    expect(screen.getByTestId("welcome-sign-up")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Based out of" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Step \d/);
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

  it("asks one thing a stop, filling in a guess, and ends at the account card", () => {
    page();
    next();
    expect(screen.getByRole("combobox", { name: "Places the group wants to go" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Based out of" })).toBeNull();
    next();
    // The dates fill themselves in with a guess.
    expect((screen.getByLabelText("Leaving on") as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((screen.getByLabelText("Home by") as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(screen.getByTestId("when-note").textContent).toMatch(/guess/);
    next();
    expect(screen.getByTestId("group-size").textContent).toBe("2");
    next();
    expect(screen.getByTestId("welcome-sign-in").textContent).toBe("Account card");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("group-size")).toBeTruthy();
    expect(screen.getByTestId("departures-board")).toBeTruthy();
  });

  it("takes the sign-in link straight to the account", () => {
    page();
    fireEvent.click(screen.getByRole("link", { name: "Sign in" }));
    expect(screen.getByTestId("welcome-sign-in").textContent).toBe("Account card");
  });
});

describe("autofill", () => {
  it("finishes what is typed with the first answer", () => {
    expect(completionOf("Tor", "Toronto Pearson")).toBe("onto Pearson");
    expect(completionOf("tor", "Toronto Pearson")).toBe("onto Pearson");
    expect(completionOf("Pearson", "Toronto Pearson")).toBe("");
    expect(completionOf("", "Toronto Pearson")).toBe("");
  });

  it("guesses dates that leave on a Saturday about two months out, for two weeks", () => {
    const { startDate, latestReturn } = suggestedDates("2026-12-18");
    expect(new Date(`${startDate}T12:00:00`).getDay()).toBe(6);
    expect(startDate >= "2027-02-16" && startDate <= "2027-02-22").toBe(true);
    expect(Math.round((Date.parse(latestReturn) - Date.parse(startDate)) / 864e5)).toBe(14);
  });
});
