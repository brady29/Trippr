import { dehydrate, QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A Map in place of IndexedDB.
const store = new Map<string, unknown>();
vi.mock("./offline-store", () => ({
  offlineStore: {
    get: async (k: string) => store.get(k),
    set: async (k: string, v: unknown) => void store.set(k, structuredClone(v)),
    remove: async (k: string) => void store.delete(k),
    clear: async () => store.clear(),
    clearExcept: async (keep: string) => {
      for (const k of [...store.keys()]) if (!k.startsWith(keep)) store.delete(k);
    },
  },
}));

const { ApiError } = await import("./api");
const { enqueue, flushOutbox, listOutbox, discard } = await import("./outbox");
const { mergeStates, restore, shouldPersist, snapshot, cacheKey } = await import("./persist");
const { keys } = await import("./query-keys");

beforeEach(() => store.clear());

describe("saved answers", () => {
  // Every answer that must stay off the device, under the key its query really uses.
  const neverSaved: (readonly unknown[])[] = [
    keys.search("t1", { q: "ramen" }),
    keys.suggestions("t1", "s1", {}),
    keys.suggestions("t1", "s1", { limit: 5 }),
    keys.cities("tok"),
    keys.path({ from: "TYO", to: "OSA", by: "2027-04-01", railOnly: true }),
    keys.travelOptions("TYO", "OSA", 2, "balanced"), // stop-legs.tsx
    keys.travelOptions("TYO", "OSA", 2, "cheapest", "economy", "2027-04-01"), // travel-options.tsx
    keys.invite("token"),
    keys.graph("t1", "trip", null, null),
  ];
  // The rest of the activities prefix is the offline library, and is saved.
  const saved: (readonly unknown[])[] = [
    keys.trips,
    keys.trip("t1"),
    keys.route("r1"),
    keys.library("r1"),
    keys.tripActivities("t1"),
    keys.activityPage("t1", { city: "TYO", offset: 0 }),
    keys.activityFacets("t1"),
    keys.comments("a1"),
    keys.explore("t1", { lat: 35, lon: 139, radiusKm: 2 } as never),
    keys.tasteVotes("t1"),
    keys.taste.trip("t1"),
    keys.bookings("t1", null),
  ];

  it("keeps recent successful answers, but not searches, suggestions or failures", () => {
    const now = Date.now();
    const q = (queryKey: readonly unknown[], status: "success" | "error", age = 0) => ({ queryKey, state: { status, dataUpdatedAt: now - age } }) as never;
    for (const key of saved) expect(shouldPersist(q(key, "success"), now), JSON.stringify(key)).toBe(true);
    for (const key of neverSaved) expect(shouldPersist(q(key, "success"), now), JSON.stringify(key)).toBe(false);
    expect(shouldPersist(q(keys.route("r1"), "error"), now)).toBe(false);
    expect(shouldPersist(q(keys.route("r1"), "success", 40 * 86_400_000), now)).toBe(false);
  });

  it("snapshots a query client and restores it into a fresh one", async () => {
    const a = new QueryClient();
    a.setQueryData(keys.route("r1"), { name: "Main" });
    a.setQueryData(keys.tripActivities("t1"), [{ id: "a1" }]);
    for (const key of neverSaved) a.setQueryData(key, { hits: [] });
    const state = snapshot(a);
    expect(state.queries.map((q) => q.queryKey)).toEqual([keys.route("r1"), keys.tripActivities("t1")]);
    store.set(cacheKey("u1"), { savedAt: 1, state });
    const b = new QueryClient();
    expect(await restore(b, "u1")).toEqual({ savedAt: 1 });
    expect(b.getQueryData(keys.route("r1"))).toEqual({ name: "Main" });
    expect(await restore(new QueryClient(), "someone-else")).toBeNull();
  });

  it("drops searches an older version saved, on restore and on the next save", async () => {
    const old = new QueryClient();
    old.setQueryData(keys.route("r1"), { name: "Main" });
    old.setQueryData(keys.search("t1", { q: "ramen" }), { hits: [] });
    old.setQueryData(keys.suggestions("t1", "s1", {}), { items: [] });
    // What the device holds from before: everything, searches included.
    const state = dehydrate(old);
    expect(state.queries).toHaveLength(3);
    store.set(cacheKey("u1"), { savedAt: 1, state });
    const b = new QueryClient();
    await restore(b, "u1");
    expect(b.getQueryCache().getAll().map((q) => q.queryKey)).toEqual([keys.route("r1")]);
    expect(mergeStates(state, snapshot(b)).queries.map((q) => q.queryKey)).toEqual([keys.route("r1")]);
  });

  it("merges what two tabs saved, keeping the newer answer for each query", () => {
    const now = Date.now();
    const entry = (hash: string, at: number, data: unknown) => ({ queryHash: hash, queryKey: [hash], state: { dataUpdatedAt: at, data } }) as never;
    const saved = { mutations: [], queries: [entry("a", now - 10, "old a"), entry("b", now - 5, "b")] };
    const next = { mutations: [], queries: [entry("a", now, "new a"), entry("c", now, "c")] };
    const merged = mergeStates(saved, next, now);
    const byHash = Object.fromEntries(merged.queries.map((q) => [q.queryHash, q.state.data]));
    expect(byHash).toEqual({ a: "new a", b: "b", c: "c" });
    // An older snapshot never replaces a newer saved answer.
    expect(mergeStates(next, saved, now).queries.find((q) => q.queryHash === "a")!.state.data).toBe("new a");
  });
});

describe("outbox", () => {
  const item = (label: string) => ({ tripId: "t1", kind: "expense" as const, method: "POST" as const, path: "/trips/t1/expenses", body: { label }, label });

  it("keeps changes per account and sends them in order", async () => {
    await enqueue("u1", item("Ramen"));
    await enqueue("u1", item("Taxi"));
    await enqueue("u2", item("Other account"));
    const sent: string[] = [];
    const result = await flushOutbox("u1", async (i) => void sent.push(i.label));
    expect(sent).toEqual(["Ramen", "Taxi"]);
    expect(result.sent).toHaveLength(2);
    expect(await listOutbox("u1")).toEqual([]);
    expect(await listOutbox("u2")).toHaveLength(1);
  });

  it("stops while still offline and drops what the API refuses", async () => {
    await enqueue("u1", item("Refused"));
    await enqueue("u1", item("Offline"));
    await enqueue("u1", item("Later"));
    const result = await flushOutbox("u1", async (i) => {
      if (i.label === "Refused") throw new ApiError(400, "bad_request", "Someone in the split isn't on this trip's ledger");
      throw new ApiError(0, "network", "Can't reach");
    });
    expect(result.refused.map((r) => r.item.label)).toEqual(["Refused"]);
    expect((await listOutbox("u1")).map((i) => i.label)).toEqual(["Offline", "Later"]);
    await discard("u1", (await listOutbox("u1"))[0]!.id);
    expect((await listOutbox("u1")).map((i) => i.label)).toEqual(["Later"]);
  });
});

describe("signing out", () => {
  it("forgets saved answers but keeps expenses that haven't been sent", async () => {
    const { forgetDevice } = await import("./persist");
    await enqueue("u1", { tripId: "t1", kind: "expense", method: "POST", path: "/x", body: {}, label: "Taxi" });
    store.set(cacheKey("u1"), { savedAt: 1, state: { queries: [], mutations: [] } });
    await forgetDevice();
    expect(store.has(cacheKey("u1"))).toBe(false);
    expect((await listOutbox("u1")).map((i) => i.label)).toEqual(["Taxi"]);
  });
});
