import { FLIGHT_PRICE_DISCLAIMER, type FlightPriceHistory, type TripFlightPrices } from "@gadaboo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nearbyFareNote } from "@/lib/flights";

// The API and sign-in are faked; everything else is the real component.
const api = vi.fn();
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<object>()), api: (...args: unknown[]) => api(...args) }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn", me: { id: "ana", name: "Ana" }, offline: false }) }));

const { FlightNotices, FlightPricePanel } = await import("./flight-prices");

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => api.mockReset());
afterEach(cleanup);

const PLANNED = "2027-05-14";
const NEARBY = "2027-05-13";

/** Tokyo to Beijing: two days with a fare for the planned date, then a day with a fare only for the day before. */
const history = (latestNearby: boolean): FlightPriceHistory => ({
  legId: "leg-1",
  status: "ok",
  provider: "travelpayouts",
  sample: false,
  origin: "HND",
  destination: "PEK",
  departDate: PLANNED,
  travellers: 6,
  points: [
    { snapshotDate: "2026-12-03", priceCad: 480, airline: "CA", stops: 0, priceDate: null },
    // An older snapshot, from before the day was stored.
    { snapshotDate: "2026-12-04", priceCad: 470, airline: "CA", stops: 0 },
    latestNearby
      ? { snapshotDate: "2026-12-05", priceCad: 386, airline: "CA", stops: 0, priceDate: NEARBY }
      : { snapshotDate: "2026-12-05", priceCad: 392, airline: "CA", stops: 0, priceDate: null },
  ],
  latest: {
    snapshotDate: "2026-12-05",
    priceCad: latestNearby ? 386 : 392,
    airline: "CA",
    stops: 0,
    priceDate: latestNearby ? NEARBY : null,
    window: [
      { date: NEARBY, priceCad: 386, airline: "CA", stops: 0 },
      { date: PLANNED, priceCad: latestNearby ? null : 392, airline: latestNearby ? null : "CA", stops: latestNearby ? null : 0 },
      { date: "2027-05-15", priceCad: 390, airline: "CA", stops: 0 },
    ],
    cheapest: { date: NEARBY, priceCad: 386, savingCad: latestNearby ? null : 6, isPlanned: false },
  },
  signal: { verdict: "buy", confidence: "low", reason: "Lower than every price we've seen.", samples: 3 } as FlightPriceHistory["signal"],
  drop: latestNearby ? { pct: 17.9, previousLowCad: 470, priceCad: 386, snapshotDate: "2026-12-05", priceDate: NEARBY } : null,
  disclaimer: FLIGHT_PRICE_DISCLAIMER,
});

describe("FlightPricePanel", () => {
  it("says which day the fare is for when the planned date had none", async () => {
    api.mockResolvedValue(history(true));
    render(wrap(<FlightPricePanel legId="leg-1" />));

    const latest = await screen.findByTestId("flight-price-latest");
    expect(latest.textContent).toContain("$386");
    expect(screen.getByTestId("flight-price-nearby").textContent).toBe(
      "This fare is for May 13, the day before your planned date. No fare was found for May 14.",
    );
    expect(screen.getByTestId("flight-price-drop").textContent).toMatch(
      /Price drop: \$386 for May 13, the day before your planned date \(no fare was found for May 14\) is 18% below the\s+previous low of \$470/,
    );
    expect(screen.getByTestId("flight-signal-nearby").textContent).toBe(
      "This advice uses the fare for May 13, the day before your planned date, because no fare was found for May 14.",
    );

    // The chart: a note under it, a hollow point, the tooltip and the table all name the day.
    const chart = screen.getByTestId("price-chart");
    expect(screen.getByTestId("price-chart-nearby-note").textContent).toBe(
      "Hollow points: no fare was found for May 14 that day, so the cheapest fare within 3 days of it is shown.",
    );
    expect(chart.querySelectorAll('circle[data-nearby="true"]')).toHaveLength(1);
    expect(chart.querySelector('[role="img"]')!.getAttribute("aria-label")).toContain("or on the cheapest day within 3 days of it when that date had no fare");
    fireEvent.keyDown(screen.getByTestId("price-chart-surface"), { key: "End" });
    expect(screen.getByTestId("price-chart-tooltip").textContent).toContain("$386 on Dec 5");
    expect(screen.getByTestId("price-chart-tooltip-nearby").textContent).toBe("fare for May 13, the day before your planned date");
    fireEvent.keyDown(screen.getByTestId("price-chart-surface"), { key: "Home" });
    expect(screen.queryByTestId("price-chart-tooltip-nearby")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show as table" }));
    const rows = [...screen.getByTestId("price-table").querySelectorAll("tbody tr")].map((r) => r.textContent);
    expect(screen.getByTestId("price-table").textContent).toContain("Fare for");
    expect(rows[0]).toContain("May 13 (nearby day)");
    expect(rows[1]).toContain("May 14");
    expect(rows[1]).not.toContain("nearby day");
  });

  it("adds nothing when every fare is for the planned date", async () => {
    api.mockResolvedValue(history(false));
    render(wrap(<FlightPricePanel legId="leg-1" />));
    expect((await screen.findByTestId("flight-price-latest")).textContent).toContain("$392");
    expect(screen.queryByTestId("flight-price-nearby")).toBeNull();
    expect(screen.queryByTestId("flight-signal-nearby")).toBeNull();
    expect(screen.queryByTestId("price-chart-nearby-note")).toBeNull();
    expect(screen.getByTestId("price-chart").querySelectorAll('circle[data-nearby="true"]')).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Show as table" }));
    expect(screen.getByTestId("price-table").textContent).not.toContain("Fare for");
  });

  it("says the advice mixes days when an earlier snapshot used a nearby day", async () => {
    const data = history(false);
    data.points[0] = { ...data.points[0]!, priceDate: "2027-05-16" };
    api.mockResolvedValue(data);
    render(wrap(<FlightPricePanel legId="leg-1" />));
    expect((await screen.findByTestId("flight-signal-nearby")).textContent).toBe(
      "On some days no fare was found for May 14, so the advice uses the cheapest fare within 3 days of it for those days.",
    );
    expect(screen.queryByTestId("flight-price-nearby")).toBeNull();
  });

  it("says when there was no fare on the planned date or near it", async () => {
    const data = history(false);
    data.latest = { ...data.latest!, priceCad: null, airline: null, stops: null, priceDate: null, cheapest: null };
    data.signal = null;
    api.mockResolvedValue(data);
    render(wrap(<FlightPricePanel legId="leg-1" />));
    expect((await screen.findByTestId("flight-price-latest")).textContent).toBe("No price found for Fri May 14 or the 3 days either side of it on Dec 5.");
  });
});

describe("FlightNotices", () => {
  const item = (legId: string, priceDate: string | null) => ({
    legId,
    stopId: "s2",
    cityName: "Beijing",
    origin: "HND",
    destination: "PEK",
    departDate: PLANNED,
    latestCad: 386,
    priceDate,
    asOf: "2026-12-05",
    verdict: "buy" as const,
    drop: { pct: 17.9, previousLowCad: 470, priceCad: 386, snapshotDate: "2026-12-05", priceDate },
  });

  it("names the nearby day in a price-drop notice, and the planned date otherwise", async () => {
    const items = [item("leg-1", NEARBY), item("leg-2", null)];
    const trip: TripFlightPrices = { enabled: true, sample: false, provider: "travelpayouts", items, notices: items, disclaimer: FLIGHT_PRICE_DISCLAIMER };
    api.mockResolvedValue(trip);
    render(wrap(<FlightNotices tripId="t1" />));
    const notices = await screen.findAllByTestId("flight-notice");
    const text = notices.map((n) => n.textContent!.replace(/\s+/g, " "));
    expect(text[0]).toBe("HND → PEK is now $386 for May 13, the day before your planned date (no fare was found for May 14), 18% below its previous low of $470.");
    expect(text[1]).toBe("HND → PEK on May 14 is now $386, 18% below its previous low of $470.");
  });
});

describe("nearbyFareNote", () => {
  it("is a sentence for a nearby day's fare and empty for the planned date's", () => {
    expect(nearbyFareNote({ priceDate: "2027-05-15", departDate: PLANNED })).toBe(
      "This fare is for May 15, the day after your planned date. No fare was found for May 14.",
    );
    expect(nearbyFareNote({ priceDate: null, departDate: PLANNED })).toBe("");
    expect(nearbyFareNote({ departDate: PLANNED })).toBe("");
    expect(nearbyFareNote({ priceDate: PLANNED, departDate: PLANNED })).toBe("");
    expect(nearbyFareNote(null)).toBe("");
  });
});
