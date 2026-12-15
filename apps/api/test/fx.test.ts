import type { ExpenseView, FxRatesView, LedgerView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories } from "../src/repositories";
import { mergeWithTable, parseBoc, rateBetween, tableRates } from "../src/services/fx/rates";
import { createFx } from "../src/services/fx/service";
import { client, signIn, startHarness, type Harness } from "./harness";

const valet = {
  observations: [
    { d: "2026-11-26", FXUSDCAD: { v: "1.3800" } },
    { d: "2026-11-27", FXUSDCAD: { v: "1.4000" }, FXJPYCAD: { v: "0.009500" }, FXCNYCAD: { v: "0.1950" }, FXBADCAD: { v: "x" } },
  ],
};
const fakeFetch = (body: unknown, counter = { n: 0 }, ok = true) =>
  (async () => {
    counter.n++;
    return new Response(JSON.stringify(body), { status: ok ? 200 : 500, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;

describe("exchange rates", () => {
  it("reads the Bank of Canada's latest day and keeps the table for what it doesn't publish", () => {
    const boc = parseBoc(valet)!;
    expect(boc).toEqual({ date: "2026-11-27", cadPer: { CAD: 1, USD: 1.4, JPY: 0.0095, CNY: 0.195 } });
    const merged = mergeWithTable(boc);
    expect(merged.source).toBe("boc");
    expect(merged.cadPer.VND).toBe(tableRates().cadPer.VND);
    expect(rateBetween(merged, "JPY", "CNY")).toBeCloseTo(0.0095 / 0.195);
    expect(rateBetween(merged, "XYZ", "CAD")).toBeNull();
    expect(parseBoc({})).toBeNull();
  });
});

describe("rates in the API", () => {
  let h: Harness;
  const calls = { n: 0 };
  beforeAll(async () => {
    h = await startHarness({ env: { FX_RATES: "boc" }, fxFetch: fakeFetch(valet, calls) });
  });
  afterAll(async () => h?.close());

  it("fetches once a day, stores the rates, and serves them to the expense form", async () => {
    const me = await signIn(h.app, "Fx Owner");
    const first = await me.api.get<FxRatesView>("/fx");
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ source: "boc", date: "2026-11-27", attribution: expect.stringContaining("Bank of Canada") });
    await me.api.get("/fx");
    expect(calls.n).toBe(1);
    expect(await createRepositories(h.db).fx.get()).toMatchObject({ date: "2026-11-27" });
    expect((await client(h.app).get("/fx")).status).toBe(401);
  });

  it("uses the day's rate for an expense entered without one", async () => {
    const me = await signIn(h.app, "Fx Ledger");
    await me.api.post(`/invites/${h.ownerInvite}/accept`);
    const ledger = (await me.api.get<LedgerView>("/trips/asia-2027/expenses")).body;
    const res = await me.api.post<ExpenseView>("/trips/asia-2027/expenses", {
      title: "Ramen",
      amount: 10000,
      currency: "JPY",
      paidBy: me.id,
      date: "2027-05-11",
      split: { mode: "equal", people: [me.id] },
    });
    expect(res.status).toBe(201);
    expect(ledger.currency).toBe("CAD");
    expect(res.body.rate).toBeCloseTo(0.0095);
    expect(res.body.ledgerAmount).toBe(9500);
  });

  it("falls back to stored rates, then the table, when the bank can't be reached", async () => {
    const repos = createRepositories(h.db);
    const later = Date.now() + 3 * 86_400_000;
    const stale = createFx({ repos, enabled: true, fetchImpl: fakeFetch({}, { n: 0 }, false), now: () => later });
    expect((await stale.current()).date).toBe("2026-11-27");
    const off = createFx({ repos, enabled: false });
    expect((await off.current()).source).toBe("table");
  });
});
