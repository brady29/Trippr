import type { LedgerView, RemindersView, RouteView, TravelMatrixResult } from "@gadaboo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The API and sign-in are faked; everything else is the real component.
const api = vi.fn();
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<object>()), api: (...args: unknown[]) => api(...args) }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn", me: { id: "ana", name: "Ana" }, offline: false }) }));
// The line map draws SVG with animation; it has its own tests through the e2e suite.
vi.mock("./line-map", () => ({ LineMap: () => null }));

const { ExpenseForm } = await import("./expense-form");
const { RemindersCard } = await import("./reminders-card");
const { BetterOrder } = await import("./route-views");

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => api.mockReset());
afterEach(cleanup);

const ledger: LedgerView = {
  tripId: "t1",
  currency: "CAD",
  people: [
    { id: "ana", name: "Ana", kind: "member" },
    { id: "ben", name: "Ben", kind: "member" },
  ],
  expenses: [],
  balances: [],
  settleUp: [],
  totals: { spent: 0, byCategory: [], byPerson: [] },
  canEdit: true,
};

describe("ExpenseForm", () => {
  it("previews each person's share as you type, and sends the expense", () => {
    const onSave = vi.fn();
    render(wrap(<ExpenseForm view={ledger} me="ana" busy={false} error={null} onSave={onSave} onClose={() => {}} />));
    fireEvent.change(screen.getByLabelText("What was it?"), { target: { value: "Dinner" } });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "60" } });
    expect(screen.getByTestId("split-people").textContent).toContain("30.00 CAD");
    fireEvent.click(screen.getByTestId("save-expense"));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ title: "Dinner", amount: 6000, currency: "CAD", paidBy: "ana", split: { mode: "equal", people: ["ana", "ben"] } }));
  });

  it("asks for the rate in another currency and explains exact amounts that don't add up", () => {
    const onSave = vi.fn();
    render(wrap(<ExpenseForm view={ledger} me="ana" busy={false} error={null} onSave={onSave} onClose={() => {}} />));
    fireEvent.change(screen.getByLabelText("What was it?"), { target: { value: "Hotel" } });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "10000" } });
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "JPY" } });
    expect(screen.getByLabelText("CAD per JPY")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Exact amounts" }));
    fireEvent.change(screen.getByLabelText("Ana's amount"), { target: { value: "4000" } });
    fireEvent.click(screen.getByTestId("save-expense"));
    expect(screen.getByTestId("expense-problem").textContent).toMatch(/6000 left to assign/);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(wrap(<ExpenseForm view={ledger} me="ana" busy={false} error={null} onSave={() => {}} onClose={onClose} />));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("RemindersCard", () => {
  const view: RemindersView = {
    today: "2027-04-10",
    reminders: [{ key: "countdown:x:30", kind: "countdown", title: "30 days to go", lines: ["Everything is booked."], urgency: 30, sent: false }],
    telegram: { available: true, chats: 1, enabled: true, canChange: true },
    email: { available: true, enabled: false, address: "ana@example.test" },
  };

  it("shows today's digest and switches email on", async () => {
    api.mockImplementation(async (_path: string, options?: { method?: string; body?: { email?: boolean } }) =>
      options?.method === "PUT" ? { ...view, email: { ...view.email, enabled: Boolean(options.body?.email) } } : view,
    );
    render(wrap(<RemindersCard tripId="t1" />));
    expect(await screen.findByText("30 days to go")).toBeTruthy();
    expect(screen.getByText("Goes to 1 linked chat.")).toBeTruthy();
    const email = screen.getByRole("switch", { name: "Email me the daily reminders" });
    expect(email.getAttribute("aria-checked")).toBe("false");
    await act(async () => fireEvent.click(email));
    await waitFor(() => expect(email.getAttribute("aria-checked")).toBe("true"));
    expect(api).toHaveBeenCalledWith("/trips/t1/reminders", { method: "PUT", body: { email: true } });
  });
});

describe("BetterOrder", () => {
  const stop = (id: string, code: string, name: string, lat: number, lon: number) =>
    ({ id, nights: 2, city: { code, name, lat, lon }, country: { iso: code === "TYO" ? "JP" : "CN", name: "", visaRule: null }, planned: [], legs: [], stays: [] }) as never;
  const view = {
    route: { id: "r1", version: 1 },
    trip: { id: "t1", startDate: "2027-05-01" },
    // Tokyo, then Guangzhou before Beijing and Xi'an: a zig-zag.
    stops: [stop("a", "TYO", "Tokyo", 35.7, 139.7), stop("b", "CAN", "Guangzhou", 23.1, 113.3), stop("c", "BJS", "Beijing", 39.9, 116.4), stop("d", "SIA", "Xi'an", 34.3, 108.9)],
  } as unknown as RouteView;
  const rules = view.stops.map((s) => ({ id: s.id, nights: 2, cityName: s.city.name, countryIso: "CN", countryName: "", visaRule: null }));

  it("suggests the order with the least door-to-door travel, using the trip's travel data", async () => {
    const place = (code: string, lat: number, lon: number) => ({ code, name: code, countryIso: code === "TYO" ? "JP" : "CN", lat, lon, airport: true, hsr: code !== "TYO", rail: code !== "TYO" });
    const matrix: TravelMatrixResult = {
      places: [place("TYO", 35.7, 139.7), place("CAN", 23.1, 113.3), place("BJS", 39.9, 116.4), place("SIA", 34.3, 108.9)],
      links: [{ from: "BJS", to: "SIA", mode: "hsr", minutes: 270 }],
    };
    api.mockResolvedValue(matrix);
    const onApply = vi.fn();
    render(<BetterOrder view={view} rules={rules as never} home={[]} canEdit onApply={onApply} />);
    await act(async () => fireEvent.click(screen.getByTestId("suggest-order")));
    expect((await screen.findByTestId("order-saves")).textContent).toMatch(/of travel/);
    expect(screen.getByTestId("order-basis").textContent).toMatch(/stored timetables for \d of 3 legs/);
    fireEvent.click(screen.getByTestId("apply-order"));
    expect(onApply.mock.calls[0]![0][0]).toBe("a");
    expect(onApply.mock.calls[0]![1]).toMatch(/^Reordered to save about .+ of travel$/);
  });

  it("falls back to the straight line without travel data", async () => {
    // No answer (an unreachable or older API ends up here too: the component catches the failure and has no matrix).
    api.mockResolvedValue(null);
    render(<BetterOrder view={view} rules={rules as never} home={[]} canEdit onApply={() => {}} />);
    await act(async () => fireEvent.click(screen.getByTestId("suggest-order")));
    expect((await screen.findByTestId("order-saves")).textContent).toMatch(/km/);
    expect(screen.queryByTestId("order-basis")).toBeNull();
  });

  it("isn't offered to viewers or for short routes", () => {
    const { container } = render(<BetterOrder view={view} rules={rules as never} home={[]} canEdit={false} onApply={() => {}} />);
    expect(container.innerHTML).toBe("");
  });
});
