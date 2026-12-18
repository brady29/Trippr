import type { NearbyResponse } from "@gadaboo/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TodayPlan } from "@/lib/today";

// The API, toasts, the plan mutation and the agent panel are faked; the section itself is real.
const api = vi.fn();
const toast = vi.fn();
const mutate = vi.fn();
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<object>()), api: (...args: unknown[]) => api(...args) }));
vi.mock("@/components/toast", () => ({ useToast: () => toast }));
vi.mock("@/lib/route-save", () => ({ usePlanDay: () => ({ mutate, isPending: false }) }));
vi.mock("next/dynamic", () => ({
  default: () =>
    function FakePanel({ initialDraft }: { initialDraft?: string }) {
      return <div data-testid="fake-agent">{initialDraft}</div>;
    },
}));

const { NearYouNow } = await import("./near-you-now");

const city = { code: "TYO", name: "Tokyo", lat: 35.6812, lon: 139.7671 };
const plan = {
  phase: "during",
  date: "2027-04-06",
  tonight: { stop: { id: "stop-1", city, arrive: "2027-04-05" }, night: 2, nights: 4, stay: { status: "booked", hotel: { name: "Hotel Gracery", lat: 35.6946, lon: 139.7012 } }, checkIn: false },
} as unknown as TodayPlan;

const answer: NearbyResponse = {
  radiusKm: 1.5,
  rainSoon: false,
  at: "2027-04-06T12:30",
  places: [
    {
      activity: { id: "a1", title: "Ichiran Ramen", cityCode: "TYO", cityName: "Tokyo", tags: ["food"], votes: 1, myVote: 1, commentCount: 0, plannedIn: [], lat: 35.659, lon: 139.7 },
      distanceM: 350,
      walkMin: 6,
      why: "You voted it up · open until 11 pm",
      onList: true,
      open: "open",
      go: [
        { kind: "google-maps", label: "Google Maps", url: "https://www.google.com/maps/dir/?api=1&destination=35.659%2C139.7&travelmode=walking" },
        { kind: "apple-maps", label: "Apple Maps", url: "https://maps.apple.com/?daddr=35.659%2C139.7&dirflg=w&q=Ichiran+Ramen" },
      ],
    },
  ],
};

function setGeolocation(impl: (ok: PositionCallback, fail: PositionErrorCallback, options?: PositionOptions) => void) {
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition: vi.fn(impl) } });
}

beforeEach(() => {
  api.mockReset();
  toast.mockReset();
  mutate.mockReset();
  api.mockResolvedValue(answer);
});
afterEach(cleanup);

describe("NearYouNow", () => {
  it("asks for the location only on press, rounds it, and lists places with why, walking time and Go", async () => {
    let asked: PositionOptions | undefined;
    setGeolocation((ok, _fail, options) => {
      asked = options;
      ok({ coords: { latitude: 35.6594123, longitude: 139.7004567 } } as GeolocationPosition);
    });
    render(<NearYouNow tripId="asia-2027" routeId="route-main" plan={plan} today="2027-04-06" canEdit />);
    expect(navigator.geolocation.getCurrentPosition).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Show what's near me/ }));
    await screen.findByText("Ichiran Ramen");
    expect(asked?.maximumAge).toBe(5 * 60_000);
    expect(api.mock.calls[0]![0]).toMatch(/^\/trips\/asia-2027\/nearby\?lat=35\.659&lon=139\.7&at=\d{4}-\d{2}-\d{2}T\d{2}%3A\d{2}$/);
    expect(screen.getByTestId("nearby-why").textContent).toBe("You voted it up · open until 11 pm");
    expect(screen.getByText("350 m · 6 min walk")).toBeTruthy();
    expect(screen.getByText("On your list")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Walk to Ichiran Ramen/ }).getAttribute("href")).toContain("travelmode=walking");
    expect(screen.queryByTestId("nearby-fallback")).toBeNull();
  });

  it("uses tonight's hotel without permission and says so, and Ask Gadaboo fills in the question with it", async () => {
    setGeolocation((_ok, fail) => fail({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError));
    render(<NearYouNow tripId="asia-2027" routeId="route-main" plan={plan} today="2027-04-06" canEdit />);
    fireEvent.click(screen.getByRole("button", { name: /Show what's near me/ }));
    expect((await screen.findByTestId("nearby-fallback")).textContent).toBe("Location is off, so this is around your hotel, Hotel Gracery.");
    expect(api.mock.calls[0]![0]).toContain("lat=35.695&lon=139.701");
    fireEvent.click(screen.getByTestId("nearby-ask"));
    expect(screen.getByTestId("fake-agent").textContent).toBe("What's good near me right now? I'm near my hotel, Hotel Gracery (35.695, 139.701).");
  });

  it("plans a place now on today's stop, and only for editors", async () => {
    setGeolocation((ok) => ok({ coords: { latitude: 35.659, longitude: 139.7 } } as GeolocationPosition));
    const { unmount } = render(<NearYouNow tripId="asia-2027" routeId="route-main" plan={plan} today="2027-04-06" canEdit />);
    fireEvent.click(screen.getByRole("button", { name: /Show what's near me/ }));
    fireEvent.click(await screen.findByTestId("nearby-plan"));
    expect(mutate).toHaveBeenCalledWith({ stopId: "stop-1", activityId: "a1", body: { day: 2, startTime: expect.stringMatching(/^\d{2}:\d[05]$/) } }, expect.anything());
    unmount();
    render(<NearYouNow tripId="asia-2027" routeId="route-main" plan={plan} today="2027-04-06" canEdit={false} />);
    fireEvent.click(screen.getByRole("button", { name: /Show what's near me/ }));
    await screen.findByText("Ichiran Ramen");
    await waitFor(() => expect(screen.queryByTestId("nearby-plan")).toBeNull());
  });
});
