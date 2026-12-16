import type { TravelMatrixResult, TravelOptionsResult } from "@gadaboo/contracts";
import { travelTimes } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories } from "../src/repositories";
import { loadLegEvidence } from "../src/services/leg-evidence";
import { client, signIn, startHarness, type Harness } from "./harness";

let h: Harness;
let api: Awaited<ReturnType<typeof signIn>>["api"];

beforeAll(async () => {
  h = await startHarness();
  api = (await signIn(h.app, "Route Planner")).api;
});

afterAll(async () => {
  await h?.close();
});

describe("GET /travel-options", () => {
  it("ranks stored links and estimates between Chongqing and Guangzhou", async () => {
    const res = await api.get<TravelOptionsResult>("/travel-options?from=CKG&to=CAN&travellers=6");
    expect(res.status).toBe(200);
    expect(res.body.distanceKm).toBeGreaterThan(900);
    const modes = res.body.options.map((o) => o.mode);
    expect(modes).toEqual(expect.arrayContaining(["flight", "hsr"]));
    // The stored high-speed link (345 min, $90) plus about 50 min to get to and board the train.
    expect(res.body.options.find((o) => o.mode === "hsr")).toMatchObject({ cost: { source: "link", known: false }, perPersonCad: 90, minutes: 395 });
    expect(res.body.options.filter((o) => o.recommended)).toHaveLength(1);
  });

  it("only offers flights between Tokyo and Beijing", async () => {
    const res = await api.get<TravelOptionsResult>("/travel-options?from=TYO&to=BJS");
    expect(res.body.options.map((o) => o.mode)).toEqual(["flight"]);
  });

  it("changes the recommendation with the priority", async () => {
    const fastest = (await api.get<TravelOptionsResult>("/travel-options?from=CKG&to=CAN&priority=fastest")).body.options[0]!;
    const cheapest = (await api.get<TravelOptionsResult>("/travel-options?from=CKG&to=CAN&priority=cheapest")).body.options[0]!;
    expect(fastest.minutes).toBeLessThanOrEqual(cheapest.minutes);
    expect(cheapest.perPersonCad).toBeLessThanOrEqual(fastest.perPersonCad);
  });

  it("prices flights in the cabin asked for, and links in either direction", async () => {
    const economy = (await api.get<TravelOptionsResult>("/travel-options?from=CAN&to=CKG")).body.options.find((o) => o.mode === "flight")!;
    const business = (await api.get<TravelOptionsResult>("/travel-options?from=CAN&to=CKG&cabin=3")).body.options.find((o) => o.mode === "flight")!;
    // The stored CKG -> CAN flight link ($120) serves the way back too.
    expect(economy).toMatchObject({ perPersonCad: 120, cost: { source: "link" } });
    expect(business.perPersonCad).toBe(455); // 120 × 3.8 = 456
    expect((await api.get("/travel-options?from=CAN&to=CKG&cabin=5")).status).toBe(400);
  });

  it("validates input and requires sign-in", async () => {
    expect((await api.get("/travel-options?from=CKG&to=CKG")).status).toBe(400);
    expect((await api.get("/travel-options?from=CKG&to=ZZZ")).status).toBe(404);
    expect((await client(h.app).get("/travel-options?from=CKG&to=CAN")).status).toBe(401);
  });
});

describe("GET /travel-matrix", () => {
  it("returns the facts and stored links a route needs for door-to-door times", async () => {
    const res = await api.get<TravelMatrixResult>("/travel-matrix?codes=ckg,CAN,TYO,CKG");
    expect(res.status).toBe(200);
    expect(res.body.places.map((p) => p.code).sort()).toEqual(["CAN", "CKG", "TYO"]);
    expect(res.body.places.find((p) => p.code === "TYO")).toMatchObject({ airport: true });
    const hsr = res.body.links.find((l) => l.mode === "hsr" && [l.from, l.to].sort().join() === "CAN,CKG");
    expect(hsr).toMatchObject({ minutes: 345 });
    expect(res.body.links.every((l) => ["CAN", "CKG", "TYO"].includes(l.from) && ["CAN", "CKG", "TYO"].includes(l.to))).toBe(true);

    // The rules turn it into times: the stored high-speed link is used between Chongqing and Guangzhou.
    const time = travelTimes(res.body.places, res.body.links);
    expect(time("CKG", "CAN")?.minutes).toBeGreaterThan(0);
    expect(time("TYO", "CKG")?.minutes).toBeGreaterThan(120);
  });

  it("validates input and requires sign-in", async () => {
    expect((await api.get("/travel-matrix?codes=")).status).toBe(400);
    expect((await client(h.app).get("/travel-matrix?codes=CKG")).status).toBe(401);
  });
});

describe("loadLegEvidence", () => {
  const travel = () => createRepositories(h.db).travel;
  const snapshot = (over: { origin?: string; departDate?: string; snapshotDate: string; priceCad: number; sample?: boolean }) =>
    createRepositories(h.db).flights.saveSnapshot({
      provider: over.sample ? "demo" : "travelpayouts",
      origin: over.origin ?? "HND",
      destination: "KIX",
      departDate: over.departDate ?? "2027-05-12",
      snapshotDate: over.snapshotDate,
      priceCad: over.priceCad,
      priceDate: null,
      airline: null,
      stops: 0,
      window: [],
      sample: over.sample ?? false,
      prevLowCad: null,
      dropPct: null,
    });

  it("finds the Links either way, and a recent real Live fare near the date", async () => {
    await snapshot({ snapshotDate: "2027-05-01", priceCad: 150 });
    await snapshot({ snapshotDate: "2027-05-03", priceCad: 140 }); // the latest for this flight
    await snapshot({ origin: "NRT", snapshotDate: "2027-05-03", priceCad: 160 });
    await snapshot({ snapshotDate: "2027-05-03", priceCad: 90, sample: true }); // demo data: never evidence
    await snapshot({ departDate: "2027-05-20", snapshotDate: "2027-05-03", priceCad: 80 }); // too far from the date
    await snapshot({ departDate: "2027-05-11", snapshotDate: "2027-04-20", priceCad: 70 }); // too old

    const evidence = await loadLegEvidence(travel(), [{ from: "TYO", to: "OSA" }, { from: "CAN", to: "CKG" }], { date: "2027-05-10", today: "2027-05-04" });
    expect(evidence("TYO", "OSA").fare).toEqual({ priceCad: 140, asOf: "2027-05-03", sample: false });
    expect(evidence("CAN", "CKG").links?.map((l) => l.mode)).toEqual(expect.arrayContaining(["flight", "hsr"]));
    expect(evidence("CAN", "CKG").fare).toBeUndefined();
    // Without a date, Links only; a pair it wasn't asked about has nothing.
    expect((await loadLegEvidence(travel(), [{ from: "TYO", to: "OSA" }]))("TYO", "OSA").fare).toBeUndefined();
    expect(evidence("SEL", "PUS")).toEqual({});
  });
});
