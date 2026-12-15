import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from "vitest";
import { loadConfig } from "../src/config";
import { chooseFetches } from "../src/modules";
import { signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const env = { APP_JWT_SECRET: "test-secret-test-secret-test-secret-123" };
const none = { fx: null, media: null, climate: null, ideas: null, linkPreviews: null, shortLinks: null };

describe("chooseFetches", () => {
  it("leaves every outside service off when NODE_ENV=test", () => {
    expect(chooseFetches(loadConfig({ ...env, NODE_ENV: "test" }))).toEqual(none);
  });

  it("turns a service on with its fake, whatever the settings say", () => {
    const fake = (async () => new Response("{}")) as unknown as typeof fetch;
    const fetches = chooseFetches(loadConfig({ ...env, NODE_ENV: "test", CLIMATE: "off" }), { climate: fake, shortLinks: fake });
    expect(fetches).toEqual({ ...none, climate: fake, shortLinks: fake });
  });

  it("uses the real fetch for each one in production, unless its setting turns it off", () => {
    expect(chooseFetches(loadConfig({ ...env, NODE_ENV: "production" }))).toEqual({
      fx: fetch,
      media: fetch,
      climate: fetch,
      ideas: fetch,
      linkPreviews: fetch,
      shortLinks: fetch,
    });
    const off = loadConfig({ ...env, NODE_ENV: "production", FX_RATES: "off", MEDIA: "off", CLIMATE: "off", IDEAS: "off", INBOX_LINK_PREVIEWS: "false" });
    expect(chooseFetches(off)).toEqual({ ...none, shortLinks: fetch });
  });

  it("lets a test turn one on by its setting alone", () => {
    expect(chooseFetches(loadConfig({ ...env, NODE_ENV: "test", FX_RATES: "boc", INBOX_LINK_PREVIEWS: "true" }))).toEqual({ ...none, fx: fetch, linkPreviews: fetch });
  });
});

describe("a test app without fakes", () => {
  let h: Harness;
  let spy: MockInstance<typeof fetch>;

  beforeAll(async () => {
    spy = vi.spyOn(globalThis, "fetch");
    h = await startHarness();
  });
  afterAll(async () => {
    spy.mockRestore();
    await h?.close();
  });

  it("sends no request outside, even where a lookup would", async () => {
    const owner = await signIn(h.app, "Offline Owner");
    await owner.api.post(`/invites/${h.ownerInvite}/accept`);

    expect((await owner.api.get("/fx")).body).toMatchObject({ source: "table" });
    expect((await owner.api.get("/climate?cities=TYO,BJS")).status).toBe(200);
    const [activity] = (await h.db.query<{ id: string }>("MATCH (a:Activity)-[:FOR]->(:Trip {id: $trip}) RETURN a.id AS id LIMIT 1", { trip: TRIP })).map((r) => r.id);
    await h.db.query("MATCH (a:Activity {id: $id}) SET a.wikidataQid = 'Q1053418', a.lat = 35.7056, a.lon = 139.7519", { id: activity });
    expect((await owner.api.get(`/trips/${TRIP}/media?ids=${activity}`)).status).toBe(200);
    // An unresolved short link has no location in it.
    expect((await owner.api.patch(`/activities/${activity}/place`, { link: "https://maps.app.goo.gl/sky" })).status).toBe(400);
    expect((await owner.api.post(`/trips/${TRIP}/inbox`, { text: "Look https://www.youtube.com/watch?v=dQw4w9WgXcQ" })).status).toBe(201);
    expect((await owner.api.get("/routes/route-main")).status).toBe(200);

    expect(spy).not.toHaveBeenCalled();
  });
});
