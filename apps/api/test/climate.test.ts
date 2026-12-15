import type { ClimateResponse } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { climateKey, lookUpClimate, parseArchive } from "../src/services/climate/service";
import { client, signIn, startHarness, type Harness } from "./harness";

/** A year of days shaped like archive-api.open-meteo.com answers: warmer in July, rain every third day. */
function archiveAnswer(base = 10) {
  const time: string[] = [];
  const highs: (number | null)[] = [];
  const lows: (number | null)[] = [];
  const rain: (number | null)[] = [];
  for (let d = new Date(Date.UTC(2025, 0, 1)); d.getUTCFullYear() === 2025; d = new Date(d.getTime() + 86_400_000)) {
    const month = d.getUTCMonth();
    time.push(d.toISOString().slice(0, 10));
    highs.push(base + 20 - Math.abs(6 - month) * 3);
    lows.push(base + 10 - Math.abs(6 - month) * 3);
    rain.push(d.getUTCDate() % 3 === 0 ? 4 : 0);
  }
  return { latitude: 35.68, longitude: 139.77, timezone: "Asia/Tokyo", daily: { time, temperature_2m_max: highs, temperature_2m_min: lows, precipitation_sum: rain } };
}

function fakeArchive() {
  const calls: URL[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    return new Response(JSON.stringify(archiveAnswer()), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("reading the weather archive", () => {
  it("reads the days of an answer, with gaps as gaps", () => {
    const days = parseArchive({ daily: { time: ["2025-05-01", "2025-05-02", "junk"], temperature_2m_max: [20.5, null, 1], temperature_2m_min: [10, 11, 1], precipitation_sum: [0, 2.5] } });
    expect(days).toEqual([
      { date: "2025-05-01", highC: 20.5, lowC: 10, rainMm: 0 },
      { date: "2025-05-02", highC: null, lowC: 11, rainMm: 2.5 },
    ]);
    expect(parseArchive({})).toEqual([]);
    expect(parseArchive(null)).toEqual([]);
  });

  it("asks for ten years of daily highs, lows and rain at the city's pin, and gives twelve months", async () => {
    const { fetchImpl, calls } = fakeArchive();
    const months = await lookUpClimate({ fetchImpl, userAgent: "t" }, 35.6812, 139.7671);
    expect(months).toHaveLength(12);
    expect(months[6]).toEqual({ month: 7, highC: 30, lowC: 20, rainMm: 40, rainDays: 10 });
    expect(months[0]).toMatchObject({ month: 1, highC: 12, lowC: 2 });
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({
      latitude: "35.6812",
      longitude: "139.7671",
      start_date: "2016-01-01",
      end_date: "2025-12-31",
      daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
      timezone: "auto",
    });
    expect(calls[0]!.origin + calls[0]!.pathname).toBe("https://archive-api.open-meteo.com/v1/archive");
  });

  it("refuses an answer that isn't a full year, and an error from the archive", async () => {
    const short = (async () => new Response(JSON.stringify({ daily: { time: ["2025-05-01"], temperature_2m_max: [20], temperature_2m_min: [10], precipitation_sum: [0] } }))) as unknown as typeof fetch;
    await expect(lookUpClimate({ fetchImpl: short, userAgent: "t" }, 1, 2)).rejects.toThrow("less than a full year");
    const down = (async () => new Response("slow down", { status: 429 })) as unknown as typeof fetch;
    await expect(lookUpClimate({ fetchImpl: down, userAgent: "t" }, 1, 2)).rejects.toThrow("answered 429");
    // A pin moved a little is the same place; moved a lot, or other years, is looked up again.
    expect(climateKey(35.6812, 139.7671)).toBe(climateKey(35.6849, 139.7702));
    expect(climateKey(35.6812, 139.7671)).not.toBe(climateKey(35.75, 139.7671));
  });
});

describe("GET /climate", () => {
  let h: Harness;
  let api: Awaited<ReturnType<typeof signIn>>["api"];
  const archive = fakeArchive();

  beforeAll(async () => {
    h = await startHarness({ env: { CLIMATE: "on" }, climateFetch: archive.fetchImpl });
    api = (await signIn(h.app, "Climate Reader")).api;
  });
  afterAll(async () => h?.close());

  it("gives each city's twelve months, looks a city up once, and says where the figures come from", async () => {
    const res = await api.get<ClimateResponse>("/climate?cities=TYO,BJS,NOPE,TYO");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.items).sort()).toEqual(["BJS", "TYO"]);
    expect(res.body.items.TYO).toHaveLength(12);
    expect(res.body.items.TYO![4]).toMatchObject({ month: 5, highC: 24, lowC: 14 });
    expect(res.body.source).toContain("Open-Meteo");
    expect(res.headers["cache-control"]).toContain("private");
    expect(archive.calls).toHaveLength(2);

    await api.get("/climate?cities=TYO,BJS");
    expect(archive.calls).toHaveLength(2);
    // One more city is one more lookup.
    await api.get("/climate?cities=TYO,SIA");
    expect(archive.calls).toHaveLength(3);
  });

  it("checks the request and the caller", async () => {
    expect((await api.get("/climate?cities=")).status).toBe(400);
    expect((await api.get(`/climate?cities=${Array.from({ length: 41 }, (_, i) => `C${i}`).join(",")}`)).status).toBe(400);
    expect((await client(h.app).get("/climate?cities=TYO")).status).toBe(401);
  });
});

describe("GET /climate while a city is still being looked up", () => {
  let h: Harness;
  let api: Awaited<ReturnType<typeof signIn>>["api"];
  let failing = true;

  beforeAll(async () => {
    const ok = fakeArchive();
    // Beijing's lookup fails until the archive "comes back".
    const fetchImpl = (async (input: string | URL) => {
      const url = new URL(String(input));
      if (failing && url.searchParams.get("latitude")?.startsWith("39.9")) return new Response("slow down", { status: 429 });
      return ok.fetchImpl(input);
    }) as unknown as typeof fetch;
    h = await startHarness({ env: { CLIMATE: "on" }, climateFetch: fetchImpl });
    api = (await signIn(h.app, "Climate Waiter")).api;
  });
  afterAll(async () => h?.close());

  it("names the cities still to come, and keeps a half-finished answer out of the browser's cache", async () => {
    const first = await api.get<ClimateResponse>("/climate?cities=TYO,BJS,NOPE");
    expect(Object.keys(first.body.items)).toEqual(["TYO"]);
    // An unknown code is not "pending": nothing will ever arrive for it.
    expect(first.body.pending).toEqual(["BJS"]);
    expect(first.headers["cache-control"]).toBe("no-store");

    failing = false;
    const second = await api.get<ClimateResponse>("/climate?cities=TYO,BJS,NOPE");
    expect(Object.keys(second.body.items).sort()).toEqual(["BJS", "TYO"]);
    expect(second.body.pending).toEqual([]);
    expect(second.headers["cache-control"]).toContain("max-age=86400");
  });
});
