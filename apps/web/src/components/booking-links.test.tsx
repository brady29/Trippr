import { hotelLinks, readGoLinkId } from "@gadaboo/rules";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL } from "@/lib/api";
import { BookingLinks } from "./booking-links";

const auth = { config: { devLogin: false, demo: false, external: false, affiliates: false } };
vi.mock("@/lib/auth", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useParams: () => ({ tripId: "asia-2027" }) }));

afterEach(() => cleanup());

const links = hotelLinks({ code: "PAR", name: "Paris", countryIso: "FR" }, "2027-05-10", "2027-05-12", 2);

describe("booking links", () => {
  it("open the sites directly, with no disclosure, when affiliates are off", () => {
    auth.config.affiliates = false;
    render(<BookingLinks links={links} />);
    const a = screen.getByText("Booking.com").closest("a")!;
    expect(a.getAttribute("href")).toBe(links[0]!.url);
    expect(screen.queryByTestId("commission-note")).toBeNull();
  });

  it("go through /go/ with the trip, and say we may earn a commission, when affiliates are on", () => {
    auth.config.affiliates = true;
    render(<BookingLinks links={links} />);
    const href = screen.getByText("Hostelworld").closest("a")!.getAttribute("href")!;
    expect(href.startsWith(`${API_URL}/go/`)).toBe(true);
    expect(readGoLinkId(href.slice(`${API_URL}/go/`.length))).toEqual({ provider: "hostelworld", url: links[1]!.url, tripId: "asia-2027", kind: "stay" });
    expect(screen.getByTestId("commission-note").textContent).toBe("We may earn a commission.");
  });
});
