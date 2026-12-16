import type { TripDetail, TripListItem } from "@gadaboo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { keys } from "./queries";

// Leaving a trip that has gone: the router, sign-in, toasts and auth headers are faked; the cache and hooks are real.
const replace = vi.fn();
const toast = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn", me: { id: "ana", name: "Ana" }, offline: false }) }));
vi.mock("@/components/toast", () => ({ useToast: () => toast }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<object>()), authHeaders: async () => ({}) }));

const { ScreenError } = await import("@/components/screen-error");
const { useTripLive } = await import("./live");

const listed = (id: string, name: string) => ({ id, name, startDate: "2027-06-10", role: "editor", routeCount: 1 }) as TripListItem;

/** A cache that knows trip t1 ("Lisbon weekend", with route rt1) and lists it with t2. */
function seeded() {
  // Kept however long the test's clock runs: nothing here watches these answers, so they'd be collected otherwise.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  qc.setQueryData(keys.trips, [listed("t1", "Lisbon weekend"), listed("t2", "Japan spring")]);
  qc.setQueryData(keys.trip("t1"), { trip: { name: "Lisbon weekend" }, routes: [{ id: "rt1" }] } as unknown as TripDetail);
  qc.setQueryData(keys.route("rt1"), { stale: true });
  return qc;
}

const wrap = (qc: QueryClient, children: ReactNode) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const listedIds = (qc: QueryClient) => qc.getQueryData<TripListItem[]>(keys.trips)?.map((t) => t.id);
const notFound = () => new ApiError(404, "not_found", "Trip not found");

/** The live stream answering with these server-sent events, then closing. */
function stream(...events: string[]) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(new TextEncoder().encode(e));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function Live({ tripId }: { tripId: string }) {
  useTripLive(tripId);
  return null;
}

beforeEach(() => {
  replace.mockReset();
  toast.mockReset();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a trip's not-found screen", () => {
  it("sends you back to My trips when the trip was on your list, and forgets it once it has gone", async () => {
    const qc = seeded();
    const view = render(wrap(qc, <ScreenError error={notFound()} what="trip" tripId="t1" />));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]![0]).toMatch(/^Lisbon weekend isn't one of your trips any more/);
    expect(listedIds(qc)).toEqual(["t2"]);
    view.unmount();
    expect(qc.getQueryData(keys.trip("t1"))).toBeUndefined();
    expect(qc.getQueryData(keys.route("rt1"))).toBeUndefined();
  });

  it("just says it isn't here for a trip that was never on your list", () => {
    const qc = seeded();
    render(wrap(qc, <ScreenError error={notFound()} what="trip" tripId="t9" />));
    expect(screen.getByText("That trip isn't here")).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(listedIds(qc)).toEqual(["t1", "t2"]);
  });
});

describe("the live stream", () => {
  it("leaves when it says the trip on your list isn't there", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    const qc = seeded();
    const view = render(wrap(qc, <Live tripId="t1" />));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(toast.mock.calls[0]![0]).toMatch(/^Lisbon weekend isn't one of your trips any more/);
    expect(listedIds(qc)).toEqual(["t2"]);
    view.unmount();
    expect(qc.getQueryData(keys.route("rt1"))).toBeUndefined();
  });

  it("leaves with a word on who deleted it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => stream('event: change\ndata: {"kind":"deleted","by":"bo"}\n\n')));
    const qc = seeded();
    render(wrap(qc, <Live tripId="t1" />));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(toast).toHaveBeenCalledWith("Lisbon weekend was deleted by an owner.", "ok");
  });

  it("leaves quietly when you deleted it yourself, in another tab", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => stream('event: change\ndata: {"kind":"deleted","by":"ana"}\n\n')));
    render(wrap(seeded(), <Live tripId="t1" />));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("coming back after being away", () => {
  /** A stream that stays open, sending nothing, until it is aborted. */
  const openStream = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    });
    return new Response(body, { status: 200 });
  });

  it("refreshes this trip and its routes, not other trips', and listens again", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", openStream);
    openStream.mockClear();
    const qc = seeded();
    qc.setQueryData(keys.route("rt_other"), { other: true });
    const refreshed = vi.spyOn(qc, "invalidateQueries");
    render(wrap(qc, <Live tripId="t1" />));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(openStream).toHaveBeenCalledTimes(1);

    // 15 minutes without a touch: it stops listening, and stays stopped.
    await act(() => vi.advanceTimersByTimeAsync(16 * 60_000));
    expect(openStream).toHaveBeenCalledTimes(1);
    expect(refreshed).not.toHaveBeenCalled();

    // Back: what may have changed is fetched again at once, and it listens again.
    fireEvent.pointerDown(window);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(openStream).toHaveBeenCalledTimes(2);
    const stale = qc.getQueryCache().findAll({ stale: true }).map((q) => JSON.stringify(q.queryKey));
    expect(stale).toContain(JSON.stringify(keys.trip("t1")));
    expect(stale).toContain(JSON.stringify(keys.route("rt1")));
    expect(stale).not.toContain(JSON.stringify(keys.route("rt_other")));
  });

  it("reconnects at once when you're back before the stopped stream has closed", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", openStream);
    openStream.mockClear();
    render(wrap(seeded(), <Live tripId="t1" />));
    await act(() => vi.advanceTimersByTimeAsync(0));
    // The idle timer fires and you move the mouse in the same moment, before the abort has settled.
    act(() => vi.advanceTimersByTime(15 * 60_000));
    fireEvent.pointerDown(window);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(openStream).toHaveBeenCalledTimes(2);
  });
});

describe("a dropped connection", () => {
  /** Streams that stay open until the test ends them (the server closing, the network dropping) or they're aborted. */
  const ends: (() => void)[] = [];
  const droppable = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        ends.push(() => controller.close());
        init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    });
    return new Response(body, { status: 200 });
  });
  const drop = async () => {
    ends.shift()?.();
    await act(() => vi.advanceTimersByTimeAsync(0));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", droppable);
    droppable.mockClear();
    ends.length = 0;
  });

  it("comes back after its backoff, and scrolling meanwhile neither hurries it nor refetches", async () => {
    const qc = seeded();
    const refreshed = vi.spyOn(qc, "invalidateQueries");
    render(wrap(qc, <Live tripId="t1" />));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await drop();
    for (let i = 0; i < 20; i++) fireEvent.scroll(window);
    await act(() => vi.advanceTimersByTimeAsync(1_900));
    expect(droppable).toHaveBeenCalledTimes(1);
    expect(refreshed).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(droppable).toHaveBeenCalledTimes(2);
  });

  it("still comes back after you've been away and returned", async () => {
    render(wrap(seeded(), <Live tripId="t1" />));
    await act(() => vi.advanceTimersByTimeAsync(0));
    // Away for 16 minutes (the stream is aborted), then back: listening again.
    ends.shift();
    await act(() => vi.advanceTimersByTimeAsync(16 * 60_000));
    fireEvent.pointerDown(window);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(droppable).toHaveBeenCalledTimes(2);
    // That connection drops: it is retried as usual.
    await drop();
    await act(() => vi.advanceTimersByTimeAsync(2_100));
    expect(droppable).toHaveBeenCalledTimes(3);
  });
});
