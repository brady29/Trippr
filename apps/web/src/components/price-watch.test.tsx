import type { WatchState } from "@gadaboo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The API, sign-in and toasts are faked; everything else is the real component.
const api = vi.fn();
const toast = vi.fn();
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<object>()), api: (...args: unknown[]) => api(...args) }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn", me: { id: "ana", name: "Ana" }, offline: false }) }));
vi.mock("@/components/toast", () => ({ useToast: () => toast }));

const { PriceWatch } = await import("./price-watch");

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const state = (over: Partial<WatchState> = {}): WatchState => ({
  kind: "flight",
  id: "leg-1",
  defaultThresholdPct: 15,
  priceCad: 1000,
  priceKind: "estimate",
  mine: null,
  watchers: [],
  watchable: true,
  ...over,
});
const watching = state({
  mine: { thresholdPct: 15, targetCad: null, since: "2026-12-15T09:05:00Z", baselineCad: 1000 },
  watchers: [
    { userId: "ana", name: "Ana", mine: true },
    { userId: "sam", name: "Sam Park", mine: false },
  ],
});

beforeEach(() => {
  api.mockReset();
  toast.mockReset();
});
afterEach(cleanup);

describe("PriceWatch", () => {
  it("watches with the defaults in one press", async () => {
    api.mockImplementation(async (path: string, options?: { method?: string }) => (options?.method === "PUT" ? watching : state()));
    render(wrap(<PriceWatch kind="legs" id="leg-1" />));
    fireEvent.click(await screen.findByRole("button", { name: "Watch" }));
    await screen.findByText("Watching");
    expect(api).toHaveBeenCalledWith("/legs/leg-1/watch", { method: "PUT", body: {} });
    expect(screen.getByTestId("price-watch-summary").textContent).toBe("You'll hear if it drops 15% below $1,000.");
    expect(screen.getByText("Sam also watches this.")).toBeTruthy();
  });

  it("sets a drop and a target, and stops watching", async () => {
    api.mockImplementation(async (_path: string, options?: { method?: string }) => (options?.method === "DELETE" ? state() : watching));
    render(wrap(<PriceWatch kind="legs" id="leg-1" />));
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByLabelText("Drop of at least (%)"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Or a price of ($)"), { target: { value: "900" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/legs/leg-1/watch", { method: "PUT", body: { thresholdPct: 20, targetCad: 900 } }));

    fireEvent.click(screen.getByRole("button", { name: "Stop watching" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/legs/leg-1/watch", { method: "DELETE" }));
    await screen.findByRole("button", { name: "Watch" });
  });

  it("refuses a drop outside 1 to 90%", async () => {
    api.mockResolvedValue(state());
    render(wrap(<PriceWatch kind="areas" id="area-1" unit="a night" what="the typical price" />));
    expect(await screen.findByText("Get a notice when the typical price drops.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set a target" }));
    fireEvent.change(screen.getByLabelText("Drop of at least (%)"), { target: { value: "0" } });
    // The browser's own check stops it first; past that, the component says why.
    fireEvent.submit(screen.getByLabelText("Drop of at least (%)").closest("form")!);
    expect(toast).toHaveBeenCalledWith("Pick a drop between 1% and 90%.", "error");
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("shows nothing for what can't be watched", async () => {
    api.mockResolvedValue(state({ watchable: false }));
    const { container } = render(wrap(<PriceWatch kind="legs" id="leg-1" />));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
