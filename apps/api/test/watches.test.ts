import type { Area, FlightPriceHistory, PushPayload, RouteView, TripFlightPrices, WatchState } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { generateVAPIDKeys } from "web-push";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories, type Repositories } from "../src/repositories";
import { runSnapshotJob } from "../src/services/flights/job";
import type { FlightPriceProvider, FlightQuery } from "../src/services/flights/provider";
import { createFlightPrices, flightHops, type FlightHop } from "../src/services/flights/service";
import { createTypicalPriceSource } from "../src/services/hotels/provider";
import type { PushSender } from "../src/services/notify/push";
import { notifierFromConfig, type Notifier } from "../src/services/notify/service";
import { checkStayWatches } from "../src/services/watches";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";
const vapid = generateVAPIDKeys();

/** Records each push instead of calling a push service. */
const pushed: { endpoint: string; payload: PushPayload }[] = [];
const pushSender: PushSender = {
  async send(target, payload) {
    pushed.push({ endpoint: target.endpoint, payload: JSON.parse(payload) as PushPayload });
    return "sent";
  },
};
const device = (n: number) => `https://push.example.test/send/watch-${n}`;
const subscription = (n: number) => ({
  endpoint: device(n),
  expirationTime: null,
  keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" },
});
const pushesTo = (n: number, since: number) => pushed.slice(since).filter((p) => p.endpoint === device(n));

/** A fake price source: every day of every flight costs `level` until a test changes it. */
let level = 1000;
const calls: FlightQuery[] = [];
const provider: FlightPriceProvider = {
  id: "fixture",
  sample: false,
  async quote(q) {
    calls.push(q);
    return { priceCad: level, airline: "XX", stops: 0 };
  },
};

let h: Harness;
let repos: Repositories;
let notices: Notifier;
let owner: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let stranger: Awaited<ReturnType<typeof signIn>>;
let hops: FlightHop[];
let day0: string;
const clock = { today: "" };
const day = (n: number) => addDays(day0, n);

const run = (extra: { force?: boolean } = {}) =>
  runSnapshotJob({
    config: h.config,
    db: h.db,
    flights: createFlightPrices({ config: h.config, repos, provider, today: () => clock.today }),
    today: clock.today,
    notices,
    ...extra,
  });

beforeAll(async () => {
  h = await startHarness({
    env: {
      FLIGHT_PRICES_ENABLED: "true",
      FLIGHT_PRICES_PROVIDER: "travelpayouts",
      // A placeholder: the tests inject a fake provider and nothing calls the real API.
      TRAVELPAYOUTS_TOKEN: "test-token-not-a-real-key",
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
    },
    pushSender,
    flightPrices: { provider, today: () => clock.today },
  });
  repos = createRepositories(h.db);
  notices = notifierFromConfig(h.config, repos.notify, { pushSender, mailer: null, telegram: null, today: () => clock.today });
  owner = await signIn(h.app, "Watch Owner");
  viewer = await signIn(h.app, "Watch Viewer");
  stranger = await signIn(h.app, "Watch Stranger");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
  await viewer.api.post(`/invites/${invite.body.token}/accept`);
  await viewer.api.post("/me/push-subscriptions", subscription(1));
  await owner.api.post("/me/push-subscriptions", subscription(2));
  hops = flightHops((await owner.api.get<RouteView>(`/routes/${MAIN}`)).body);
  day0 = addDays(hops.map((x) => x.departDate).sort()[0]!, -60);
  clock.today = day0;
});

afterAll(async () => {
  await h?.close();
});

describe("watching a flight", () => {
  it("knows the flight out from home by city", () => {
    expect(hops[0]).toMatchObject({ kind: "out", origin: "YYZ", fromName: "Toronto" });
    expect(hops.slice(1).every((x) => x.kind === "between")).toBe(true);
  });

  it("lets anyone on the trip watch a flight, with the default threshold", async () => {
    const leg = hops[0]!.legId;
    const before = await viewer.api.get<WatchState>(`/legs/${leg}/watch`);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ kind: "flight", id: leg, watchable: true, defaultThresholdPct: 15, priceCad: null, mine: null, watchers: [] });

    const res = await viewer.api.put<WatchState>(`/legs/${leg}/watch`, {});
    expect(res.status).toBe(200);
    expect(res.body.mine).toMatchObject({ thresholdPct: 15, targetCad: null, baselineCad: null });
    expect(res.body.watchers).toEqual([{ userId: viewer.id, name: "Watch Viewer", mine: true }]);

    const seen = (await owner.api.get<WatchState>(`/legs/${leg}/watch`)).body;
    expect(seen.mine).toBeNull();
    expect(seen.watchers).toEqual([{ userId: viewer.id, name: "Watch Viewer", mine: false }]);
  });

  it("changes the threshold and target but keeps when it started", async () => {
    const leg = hops[0]!.legId;
    const since = (await viewer.api.get<WatchState>(`/legs/${leg}/watch`)).body.mine!.since;
    const res = await viewer.api.put<WatchState>(`/legs/${leg}/watch`, { thresholdPct: 20, targetCad: 900 });
    expect(res.body.mine).toEqual({ thresholdPct: 20, targetCad: 900, since, baselineCad: null });
    const cleared = await viewer.api.put<WatchState>(`/legs/${leg}/watch`, { targetCad: null });
    expect(cleared.body.mine).toMatchObject({ thresholdPct: 15, targetCad: null, since });
  });

  it("shows who watches each flight on the trip's flight lines", async () => {
    const leg = hops[0]!.legId;
    const mine = (await viewer.api.get<TripFlightPrices>(`/trips/${TRIP}/flight-prices`)).body.items.find((i) => i.legId === leg)!;
    expect(mine).toMatchObject({ watching: true, watchers: 1, kind: "out", fromName: "Toronto" });
    const theirs = (await owner.api.get<TripFlightPrices>(`/trips/${TRIP}/flight-prices`)).body.items.find((i) => i.legId === leg)!;
    expect(theirs).toMatchObject({ watching: false, watchers: 1 });
  });

  it("refuses bad settings, other kinds of ticket, strangers, signed-out callers and the demo", async () => {
    const leg = hops[0]!.legId;
    expect((await viewer.api.put(`/legs/${leg}/watch`, { thresholdPct: 0 })).status).toBe(400);
    expect((await viewer.api.put(`/legs/${leg}/watch`, { targetCad: -5 })).status).toBe(400);
    expect((await viewer.api.put(`/legs/${leg}/watch`, { colour: "red" })).status).toBe(400);

    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const train = view.stops.flatMap((s) => s.legs).find((l) => l.mode === "hsr")!;
    const refused = await viewer.api.put(`/legs/${train.id}/watch`, {});
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe("I only track prices for flights between two airports.");
    expect((await viewer.api.get<WatchState>(`/legs/${train.id}/watch`)).body.watchable).toBe(false);

    expect((await stranger.api.put(`/legs/${leg}/watch`, {})).status).toBe(404);
    expect((await stranger.api.get(`/legs/${leg}/watch`)).status).toBe(404);
    expect((await client(h.app).put(`/legs/${leg}/watch`, {})).status).toBe(401);
    const demo = client(h.app, (await client(h.app).post("/auth/demo")).body.token);
    // The demo opens only its own trip, so this trip's legs are hidden from it.
    expect((await demo.get(`/legs/${leg}/watch`)).status).toBe(404);
    expect((await demo.put(`/legs/${leg}/watch`, {})).status).toBe(403);
  });

  it("stops watching", async () => {
    const leg = hops[0]!.legId;
    const res = await viewer.api.del<WatchState>(`/legs/${leg}/watch`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mine: null, watchers: [] });
    // Watch again for the job's tests.
    await viewer.api.put(`/legs/${leg}/watch`, {});
  });
});

describe("the snapshot job tells watchers about drops", () => {
  it("takes the first price as the starting price and sends nothing (day 0)", async () => {
    const since = pushed.length;
    const r = await run();
    expect(r).toMatchObject({ status: "done", written: hops.length });
    expect(r.watches).toEqual({ checked: 1, sent: 0 });
    expect(pushed.length).toBe(since);
    const state = (await viewer.api.get<WatchState>(`/legs/${hops[0]!.legId}/watch`)).body;
    expect(state).toMatchObject({ priceCad: 1000, priceKind: "estimate", mine: { baselineCad: 1000 } });
  });

  it("stays quiet for a drop under the threshold (day 1, 10%)", async () => {
    clock.today = day(1);
    level = 900;
    const since = pushed.length;
    expect((await run()).watches).toEqual({ checked: 1, sent: 0 });
    expect(pushed.length).toBe(since);
  });

  it("sends a push with the spec's wording and a link to the leg (day 2, 22%)", async () => {
    clock.today = day(2);
    level = 780;
    const since = pushed.length;
    const r = await run();
    expect(r.watches).toEqual({ checked: 1, sent: 1 });
    const mine = pushesTo(1, since);
    expect(mine).toHaveLength(1);
    const what = `${hops[0]!.fromName} to ${hops[0]!.toName}`;
    expect(mine[0]!.payload).toEqual({
      kind: "price_drop",
      tripId: TRIP,
      title: `Price drop: ${what}`,
      body: `${what} is $780, down $220 since you started watching. Book or keep waiting.`,
      url: `/trips/${TRIP}/routes/${MAIN}?leg=${hops[0]!.legId}#stop-${hops[0]!.stopId}`,
      tag: `price_drop:leg:${hops[0]!.legId}`,
    });
    // Nobody else watches it.
    expect(pushesTo(2, since)).toEqual([]);
  });

  it("sends once a day per watch, and not again for the same low", async () => {
    let since = pushed.length;
    expect((await run({ force: true })).watches.sent).toBe(0);
    expect(pushed.length).toBe(since);

    clock.today = day(3);
    expect((await run()).watches.sent).toBe(0);
    expect(pushed.length).toBe(since);

    clock.today = day(4);
    level = 700;
    since = pushed.length;
    expect((await run()).watches.sent).toBe(1);
    expect(pushesTo(1, since)[0]!.payload.body).toContain("is $700, down $300 since you started watching");
  });

  it("sends when a price reaches a member's target, even for a small drop", async () => {
    const leg = hops[1]!.legId;
    await owner.api.put(`/legs/${leg}/watch`, { targetCad: 690 });
    expect((await owner.api.get<WatchState>(`/legs/${leg}/watch`)).body.mine).toMatchObject({ baselineCad: 700, targetCad: 690 });
    clock.today = day(5);
    level = 690;
    const since = pushed.length;
    const r = await run();
    const what = `${hops[1]!.fromName} to ${hops[1]!.toName}`;
    expect(pushesTo(2, since).map((p) => p.payload.body)).toEqual([`${what} is $690, down $10 since you started watching. Book or keep waiting.`]);
    // The viewer's watch on the first flight hears too: $690 is lower than the $700 they were last told about.
    expect(pushesTo(1, since).map((p) => p.payload.body)).toEqual([expect.stringContaining("is $690, down $310")]);
    expect(r.watches.sent).toBe(2);
  });

  it("sends nothing to someone who has left the trip", async () => {
    const leaver = await signIn(h.app, "Watch Leaver");
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
    await leaver.api.post(`/invites/${invite.body.token}/accept`);
    await leaver.api.post("/me/push-subscriptions", subscription(3));
    const leg = hops[2]!.legId;
    await leaver.api.put(`/legs/${leg}/watch`, { targetCad: 5000 });
    await h.db.query("MATCH (:User {id: $id})-[m:MEMBER_OF]->(:Trip {id: $trip}) DELETE m", { id: leaver.id, trip: TRIP });
    clock.today = day(6);
    const since = pushed.length;
    await run();
    expect(pushesTo(3, since)).toEqual([]);
  });
});

describe("the flight home", () => {
  it("is tracked by the job and can be watched", async () => {
    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const from = hops.at(-1)!.destination;
    const added = await owner.api.post<RouteView>(`/routes/${MAIN}/home-legs`, {
      mode: "flight",
      from: { kind: "airport", id: from },
      to: { kind: "airport", id: "YYZ" },
      version: view.route.version,
    });
    expect(added.status).toBe(201);
    const homeLeg = added.body.homeLegs[0]!;
    const home = flightHops(added.body).find((x) => x.legId === homeLeg.id)!;
    expect(home).toMatchObject({ kind: "home", stopId: "home", origin: from, destination: "YYZ", toName: "Toronto", departDate: added.body.checks.returnDate });

    clock.today = day(7);
    calls.length = 0;
    const r = await run();
    expect(r.flights).toBe(hops.length + 1);
    expect(calls.some((c) => c.origin === from && c.destination === "YYZ")).toBe(true);
    const prices = (await owner.api.get<FlightPriceHistory>(`/legs/${homeLeg.id}/flight-prices`)).body;
    expect(prices).toMatchObject({ status: "ok", origin: from, destination: "YYZ" });
    const items = (await owner.api.get<TripFlightPrices>(`/trips/${TRIP}/flight-prices`)).body.items;
    expect(items.find((i) => i.legId === homeLeg.id)).toMatchObject({ kind: "home", toName: "Toronto" });

    const watch = await owner.api.put<WatchState>(`/legs/${homeLeg.id}/watch`, {});
    expect(watch.body).toMatchObject({ watchable: true, priceCad: level, mine: { baselineCad: level } });
    clock.today = day(8);
    level = 400;
    const since = pushed.length;
    await run();
    const sent = pushesTo(2, since).find((p) => p.payload.tag === `price_drop:leg:${homeLeg.id}`);
    expect(sent?.payload.url).toBe(`/trips/${TRIP}/routes/${MAIN}?leg=${homeLeg.id}#home-card`);
    expect(sent?.payload.body).toMatch(/to Toronto is \$400, down \$290 since you started watching/);
  });
});

describe("watching a stay's typical price", () => {
  let area: Area;
  let bare: Area;
  const setTypical = (id: string, medianCad: number) =>
    h.db.query("MATCH (a:Area {id: $id}) SET a.stay = $stay", { id, stay: JSON.stringify({ price: { medianCad }, snapshotDate: "2026-09-30" }) });

  beforeAll(async () => {
    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const city = view.stops[0]!.city.code;
    area = (await owner.api.post<Area>("/areas", { tripId: TRIP, cityCode: city, name: "Watch Test Area" })).body;
    bare = (await owner.api.post<Area>("/areas", { tripId: TRIP, cityCode: city, name: "No Data Area" })).body;
    await setTypical(area.id, 200);
  });

  it("watches the area's typical price, labelled as typical", async () => {
    const res = await viewer.api.put<WatchState>(`/areas/${area.id}/watch`, { thresholdPct: 10 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: "stay", priceCad: 200, priceKind: "typical", watchable: true, mine: { thresholdPct: 10, baselineCad: 200 } });
    expect((await stranger.api.get(`/areas/${area.id}/watch`)).status).toBe(404);
    const none = await viewer.api.put(`/areas/${bare.id}/watch`, {});
    expect(none.status).toBe(400);
    expect(none.body.error.message).toMatch(/no typical price/);
  });

  it("tells the watcher when the typical price drops after a data load", async () => {
    const source = createTypicalPriceSource(repos);
    let since = pushed.length;
    expect(await checkStayWatches({ repos, notices, source, today: day(9) })).toMatchObject({ checked: 1, sent: 0 });
    expect(pushed.length).toBe(since);

    await setTypical(area.id, 170);
    since = pushed.length;
    expect(await checkStayWatches({ repos, notices, source, today: day(9) })).toMatchObject({ checked: 1, sent: 1 });
    const [sent] = pushesTo(1, since);
    expect(sent!.payload).toMatchObject({
      kind: "price_drop",
      title: "Price drop: stays in Watch Test Area",
      body: "The typical price in Watch Test Area is $170 a night, down $30 since you started watching. Book or keep waiting.",
      tag: `price_drop:area:${area.id}`,
    });
    expect(sent!.payload.url).toMatch(new RegExp(`^/trips/${TRIP}/routes/${MAIN}\\?stay=`));
    // The same low isn't sent again.
    since = pushed.length;
    expect((await checkStayWatches({ repos, notices, source, today: day(10) })).sent).toBe(0);
    expect(pushed.length).toBe(since);
  });
});
