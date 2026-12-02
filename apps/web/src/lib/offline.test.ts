import { QueryClient } from "@tanstack/react-query";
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

beforeEach(() => store.clear());

describe("saved answers", () => {
  it("keeps recent successful answers, but not searches or failures", () => {
    const now = Date.now();
    const q = (key: string, status: "success" | "error", age = 0) => ({ queryKey: [key, "x"], state: { status, dataUpdatedAt: now - age } }) as never;
    expect(shouldPersist(q("route", "success"), now)).toBe(true);
    expect(shouldPersist(q("search", "success"), now)).toBe(false);
    expect(shouldPersist(q("route", "error"), now)).toBe(false);
    expect(shouldPersist(q("route", "success", 40 * 86_400_000), now)).toBe(false);
  });

  it("snapshots a query client and restores it into a fresh one", async () => {
    const a = new QueryClient();
    a.setQueryData(["route", "r1"], { name: "Main" });
    a.setQueryData(["search", "ramen"], { hits: [] });
    const state = snapshot(a);
    expect(state.queries.map((q) => q.queryKey[0])).toEqual(["route"]);
    store.set(cacheKey("u1"), { savedAt: 1, state });
    const b = new QueryClient();
    expect(await restore(b, "u1")).toEqual({ savedAt: 1 });
    expect(b.getQueryData(["route", "r1"])).toEqual({ name: "Main" });
    expect(await restore(new QueryClient(), "someone-else")).toBeNull();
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
