import { goLinkId, hotelLinks, travelLinks } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { client, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const PARIS = { code: "PAR", name: "Paris", countryIso: "FR" };
const booking = hotelLinks(PARIS, "2027-05-10", "2027-05-12", 2)[0]!;
const trainline = travelLinks("train", PARIS, { code: "LYO", name: "Lyon", countryIso: "FR" }, null, 2)[0]!;

/** Base64url written out here, so the test doesn't trust the encoder the API uses. */
const forged = (body: unknown) => {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bits = [...JSON.stringify(body)].map((c) => c.charCodeAt(0).toString(2).padStart(8, "0")).join("");
  return (bits.match(/.{1,6}/g) ?? []).map((b) => abc[parseInt(b.padEnd(6, "0"), 2)]).join("");
};

describe("booking links through /go/ with affiliates set", () => {
  let h: Harness;
  const clicks = async () =>
    (await h.db.query<{ site: string; kind: string; tripId: string | null; count: number }>(
      "MATCH (c:BookingClick) RETURN c.site AS site, c.kind AS kind, c.tripId AS tripId, c.count AS count ORDER BY site, tripId",
    )).map((r) => ({ ...r, count: Number(r.count) }));

  beforeAll(async () => {
    h = await startHarness({ env: { AFFILIATES_JSON: JSON.stringify({ booking: { aid: "1234567" }, tripcom: { Allianceid: "1", SID: "2" } }) } });
  });
  afterAll(async () => h?.close());

  it("tells the web app that affiliates are on", async () => {
    expect((await client(h.app).get("/auth/config")).body).toMatchObject({ affiliates: true });
  });

  it("counts the click and sends the browser on with the site's parameters, no sign-in needed", async () => {
    const res = await h.app.inject({ method: "GET", url: `/go/${goLinkId({ provider: "booking", url: booking.url, tripId: TRIP })}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${booking.url}&aid=1234567`);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    await h.app.inject({ method: "GET", url: `/go/${goLinkId({ provider: "booking", url: booking.url, tripId: TRIP })}` });
    expect(await clicks()).toEqual([{ site: "booking", kind: "stay", tripId: TRIP, count: 2 }]);
  });

  it("leaves a site with no parameters as it is, and counts a trip it doesn't know without one", async () => {
    const res = await h.app.inject({ method: "GET", url: `/go/${goLinkId({ provider: "trainline", url: trainline.url, tripId: "no-such-trip" })}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(trainline.url);
    expect((await clicks()).find((c) => c.site === "trainline")).toEqual({ site: "trainline", kind: "transport", tripId: null, count: 1 });
  });

  it("is never an open redirect", async () => {
    const before = await clicks();
    const bad = [
      forged({ p: "booking", u: "https://evil.example/" }),
      forged({ p: "booking", u: "https://www.booking.com.evil.example/x" }),
      forged({ p: "booking", u: "https://www.booking.com@evil.example/" }),
      forged({ p: "booking", u: "//evil.example/" }),
      forged({ p: "booking", u: "https://www.booking.com//evil.example/" }),
      forged({ p: "agoda", u: booking.url }),
      forged({ p: "evil", u: "https://evil.example/" }),
      "not-a-link",
      encodeURIComponent("https://evil.example/"),
    ];
    for (const id of bad) {
      const res = await h.app.inject({ method: "GET", url: `/go/${id}` });
      expect(res.statusCode, id).toBe(404);
      expect(res.headers.location).toBeUndefined();
    }
    expect(await clicks()).toEqual(before);
  });

  it("refuses a setting for a site it doesn't know", () => {
    const env = { APP_JWT_SECRET: "test-secret-test-secret-test-secret-123" };
    expect(() => loadConfig({ ...env, AFFILIATES_JSON: '{"evil":{"a":"b"}}' })).toThrow(/AFFILIATES_JSON/);
    expect(() => loadConfig({ ...env, AFFILIATES_JSON: "not json" })).toThrow(/AFFILIATES_JSON/);
    expect(loadConfig({ ...env, AFFILIATES_JSON: "" }).AFFILIATES_JSON).toBeUndefined();
  });
});

describe("booking links with no affiliates set", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => h?.close());

  it("keeps the links as they are, and says so", async () => {
    expect((await client(h.app).get("/auth/config")).body).toMatchObject({ affiliates: false });
    const res = await h.app.inject({ method: "GET", url: `/go/${goLinkId({ provider: "booking", url: booking.url })}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(booking.url);
  });
});
