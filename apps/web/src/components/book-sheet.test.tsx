import type { BookingOffer, BookingProviderInfo, BookingRecord } from "@gadaboo/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookTarget } from "@/lib/booking";

const provider: BookingProviderInfo = { id: "demo", name: "Demo Tours", embeddable: true };
const offer: BookingOffer = {
  id: "o1",
  title: "Entry ticket",
  detail: "Show it on your phone.",
  date: "2027-04-11",
  endDate: null,
  people: 2,
  amount: 80,
  currency: "CAD",
  amountCad: 80,
  cancellation: "Free cancellation until Sat 10 Apr",
  freeCancelUntil: "2027-04-10",
};

const state = {
  provider: provider as BookingProviderInfo | null,
  offers: [offer] as BookingOffer[],
  records: [] as BookingRecord[],
  mutate: vi.fn(),
};

vi.mock("@/lib/booking", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/booking")>();
  return {
    ...real,
    useBookingProvider: () => state.provider,
    useBookingOffers: () => ({ data: state.provider ? { provider: state.provider, offers: state.offers } : undefined }),
    useBookingRecords: () => ({ data: { provider: state.provider, records: state.records } }),
    useCheckout: () => ({ mutate: state.mutate, isPending: false, error: null }),
  };
});
vi.mock("./toast", () => ({ useToast: () => () => {} }));

const { BookControl } = await import("./book-sheet");

const target: BookTarget = { kind: "activity", tripId: "t1", activityId: "a1", stopId: "s1", title: "Terracotta Army", date: "2027-04-11" };

beforeEach(() => {
  state.provider = provider;
  state.offers = [offer];
  state.records = [];
  state.mutate.mockReset();
});
afterEach(() => cleanup());

describe("Book", () => {
  it("shows nothing without a provider, so only the booking links remain", () => {
    state.provider = null;
    const { container } = render(<BookControl target={target} people={2} canBook />);
    expect(container.innerHTML).toBe("");
  });

  it("shows nothing when the provider has no offers, or the member can't edit", () => {
    state.offers = [];
    expect(render(<BookControl target={target} people={2} canBook />).container.innerHTML).toBe("");
    cleanup();
    state.offers = [offer];
    expect(render(<BookControl target={target} people={2} canBook={false} />).container.innerHTML).toBe("");
  });

  it("opens the offers with a clear line that payment happens with the provider, then starts the checkout", () => {
    render(<BookControl target={target} people={2} canBook />);
    fireEvent.click(screen.getByTestId("book-button"));
    expect(screen.getByTestId("book-sheet")).toBeTruthy();
    expect(screen.getByText("Entry ticket")).toBeTruthy();
    expect(screen.getByText("$80")).toBeTruthy();
    expect(screen.getByTestId("book-pay-note").textContent).toBe("You pay Demo Tours on their page, not Gadaboo. Gadaboo never sees your card.");
    fireEvent.click(screen.getByLabelText("Choose Entry ticket"));
    expect(state.mutate).toHaveBeenCalledWith(
      { kind: "activity", activityId: "a1", stopId: "s1", offerId: "o1", people: 2, date: "2027-04-11" },
      expect.anything(),
    );
  });

  it("shows the provider's checkout in a frame when it allows that, and a new-tab link when it doesn't", () => {
    for (const embeddable of [true, false]) {
      state.mutate.mockImplementation((_body, opts: { onSuccess: (r: unknown) => void }) =>
        opts.onSuccess({
          booking: { id: "bk_1" },
          checkout: { url: "https://api.test/booking-demo/checkout/s1", embeddable, expiresAt: "2027-01-01T00:30:00Z" },
        }),
      );
      render(<BookControl target={target} people={2} canBook />);
      fireEvent.click(screen.getByTestId("book-button"));
      fireEvent.click(screen.getByLabelText("Choose Entry ticket"));
      if (embeddable) {
        expect(screen.getByTestId("book-checkout-frame").getAttribute("src")).toBe("https://api.test/booking-demo/checkout/s1");
      } else {
        expect(screen.queryByTestId("book-checkout-frame")).toBeNull();
        const link = screen.getByText("Open the Demo Tours checkout").closest("a")!;
        expect(link.getAttribute("target")).toBe("_blank");
        expect(link.getAttribute("rel")).toContain("noopener");
      }
      cleanup();
    }
  });

  it("says Booked with the reference once the booking is confirmed", () => {
    state.records = [
      {
        id: "bk_1",
        tripId: "t1",
        kind: "activity",
        activityId: "a1",
        stopId: "s1",
        hotelId: null,
        title: "Terracotta Army",
        offerTitle: "Entry ticket",
        date: "2027-04-11",
        endDate: null,
        people: 2,
        amount: 80,
        currency: "CAD",
        provider: "demo",
        status: "confirmed",
        reference: "DEMO-7K2Q9X",
        mine: true,
        bookedBy: "Sam",
        createdAt: "2027-01-01T00:00:00Z",
        confirmedAt: "2027-01-01T00:01:00Z",
      },
    ];
    render(<BookControl target={target} people={2} canBook />);
    expect(screen.getByTestId("booked-badge").textContent).toBe("Booked · DEMO-7K2Q9X");
    expect(screen.queryByTestId("book-button")).toBeNull();
  });
});
