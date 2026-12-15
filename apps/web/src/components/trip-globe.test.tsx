import type { Leg, RouteView, StopView } from "@gadaboo/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TripGlobe from "./trip-globe";

const hub = (code: string, cityCode: string, cityName: string, lat: number, lon: number) =>
  ({ kind: "airport", id: code, code, name: code, lat, lon, cityCode, cityName }) as Leg["from"];
const flight: Leg = {
  id: "l1",
  seq: 0,
  mode: "flight",
  status: "booked",
  from: hub("YYZ", "YTO", "Toronto", 43.68, -79.63),
  to: hub("HND", "TYO", "Tokyo", 35.55, 139.78),
  operator: "Air Canada",
  number: "AC 1",
  departAt: "2027-05-09T13:05-04:00",
};
const stop = (id: string, code: string, name: string, lat: number, lon: number, legs: Leg[], planned: string[]) =>
  ({
    id,
    order: 0,
    nights: 4,
    arriveMode: "flight",
    arrive: "2027-05-10",
    depart: "2027-05-14",
    city: { code, name, lat, lon, countryIso: "JP", countryName: "Japan" },
    country: { iso: "JP", name: "Japan" },
    planned: planned.map((title, i) => ({ id: `${id}-${i}`, title })),
    legs,
    stays:
      id !== "s1"
        ? []
        : [{ status: "booked", hotel: { id: "h1", name: "Hotel Gracery", url: null, priceCadPerNight: 120, sleeps: 2 }, perPersonCadPerNight: 60 }],
  }) as unknown as StopView;
const view = {
  route: { id: "r", name: "Main", tripId: "t", version: 1 },
  trip: { id: "t", name: "Asia 2027", startDate: "2027-05-10", homeCity: "Toronto" },
  stops: [stop("s1", "TYO", "Tokyo", 35.68, 139.69, [flight], ["Sumo", "Kabuki"]), stop("s2", "KYO", "Kyoto", 35.01, 135.77, [], [])],
  homeLegs: [],
  checks: { returnDate: "2027-06-16" },
} as unknown as RouteView;

afterEach(cleanup);

describe("3D trip globe", () => {
  it("shows the real trip in the card and steps through it from the rail", () => {
    // jsdom has no canvas, so no globe is drawn; the card and the rail still work.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onClose = vi.fn();
    const onShowStop = vi.fn();
    render(<TripGlobe view={view} onClose={onClose} onShowStop={onShowStop} />);
    const dialog = screen.getByRole("dialog", { name: "3D globe of Main" });
    expect(dialog.textContent).toContain("Setting off");
    // Leaving on the day the ticket out departs, not the trip's start.
    expect(dialog.textContent).toContain("Leaving Sun, May 9");

    act(() => fireEvent.click(screen.getByRole("button", { name: /^TYO/ })));
    const card = screen.getByTestId("trip-globe-card");
    expect(card.textContent).toContain("Tokyo");
    expect(card.textContent).toContain("YYZ → HND");
    expect(card.textContent).toContain("Air Canada AC 1");
    expect(card.textContent).toContain("Booked");
    expect(card.textContent).toContain("Hotel Gracery");
    expect(card.textContent).toContain("Sumo");

    act(() => fireEvent.keyDown(window, { key: "ArrowRight" }));
    expect(card.textContent).toContain("Kyoto");
    expect(card.textContent).toContain("No hotel picked yet.");

    act(() => fireEvent.click(screen.getByRole("button", { name: "Show Kyoto in the route" })));
    expect(onShowStop).toHaveBeenCalledWith("s2");
    act(() => fireEvent.keyDown(window, { key: "Escape" }));
    expect(onClose).toHaveBeenCalled();
  });
});
