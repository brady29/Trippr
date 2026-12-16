import type { AuthToken, InboxResult, LibraryActivity, SeedIdeasResult, SeedResult } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeSeedReader } from "../src/services/seed/fake";
import { INSTAGRAM_MESSAGE } from "../src/services/seed/service";
import { client, signIn, startHarness, type Harness } from "./harness";
import { form, gif, jpeg, pdf } from "./upload-kit";

/** Start a trip from a link or a screenshot (spec feature 5): POST /seed, and its places becoming ideas on the trip. */

let h: Harness;
let ipCounter = 0;

const reader = createFakeSeedReader((input) => {
  if (input.url?.includes("instagram.com")) return { readable: false };
  if (input.text.includes("long list")) {
    return {
      cities: [{ name: "Seoul", cityCode: "SEL", countryIso: "KR" }],
      places: Array.from({ length: 25 }, (_, i) => ({ name: `Seoul place ${i + 1}`, cityName: "Seoul", cityCode: "SEL", url: null, note: null, tags: ["food"] })),
    };
  }
  return {
    title: "Chengdu food trip",
    country: "CN",
    cities: [{ name: "Chengdu", cityCode: "CTU", countryIso: "CN" }],
    suggestedDays: 4,
    notes: "Hot pot and pandas.",
    places: [
      { name: "Shu Jiu Xiang Hotpot", cityName: "Chengdu", cityCode: "CTU", url: null, note: "The broth everyone queues for.", tags: ["food"] },
      { name: "Chengdu Research Base of Giant Panda Breeding", cityName: "Chengdu", cityCode: null, url: "https://www.panda.org.cn/en/", note: null, tags: ["nature"] },
    ],
  };
});

/** A new guest from its own address (each address may make three a day). */
async function newGuest() {
  const res = await h.app.inject({ method: "POST", url: "/auth/guest", payload: {}, remoteAddress: `10.1.0.${++ipCounter}` });
  const json = res.json() as AuthToken;
  return { token: json.token, id: json.user.id, api: client(h.app, json.token) };
}

async function upload(token: string, parts: Parameters<typeof form>[0]) {
  const body = form(parts);
  const res = await h.app.inject({ method: "POST", url: "/seed", payload: body.payload, headers: { ...body.headers, authorization: `Bearer ${token}` } });
  return { status: res.statusCode, body: res.json() as SeedResult & { error?: { code: string; message: string; details?: { kind: string } } } };
}

beforeAll(async () => {
  // Two seed reads a day for guests, so the third shows the limit.
  h = await startHarness({ seedReader: reader, env: { AI_GUEST_READS: "2" } });
});
afterAll(async () => {
  await h?.close();
});

describe("POST /seed", () => {
  it("needs a sign-in, and the demo can't use it", async () => {
    expect((await client(h.app).post("/seed", { url: "https://www.tiktok.com/@a/video/1" })).status).toBe(401);
    const demo = (await client(h.app).post<AuthToken>("/auth/demo")).body;
    const res = await client(h.app, demo.token).post("/seed", { url: "https://www.tiktok.com/@a/video/1" });
    expect(res.status).toBe(403);
  });

  it("reads a link for a guest into cities, a country, days, a title and places", async () => {
    const g = await newGuest();
    const res = await g.api.post<SeedResult>("/seed", { url: "https://www.tiktok.com/@eats/video/123" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      title: "Chengdu food trip",
      country: { iso: "CN", name: "China" },
      suggestedDays: 4,
      notes: "Hot pot and pandas.",
      url: "https://www.tiktok.com/@eats/video/123",
      more: [],
      message: null,
    });
    expect(res.body.cities.map((c) => c.code)).toEqual(["CTU"]);
    expect(res.body.cities[0]).toMatchObject({ name: "Chengdu", countryIso: "CN" });
    expect(res.body.places.map((p) => [p.name, p.cityCode])).toEqual([
      ["Shu Jiu Xiang Hotpot", "CTU"],
      ["Chengdu Research Base of Giant Panda Breeding", "CTU"],
    ]);
    // A place without a link of its own keeps the post's.
    expect(res.body.places[0]!.url).toBe("https://www.tiktok.com/@eats/video/123");
    expect(res.body.places[1]!.url).toBe("https://www.panda.org.cn/en/");
    expect(reader.calls.at(-1)).toMatchObject({ url: "https://www.tiktok.com/@eats/video/123", file: null });
  });

  it("counts each read against the guest's daily allowance", async () => {
    const g = await newGuest();
    expect((await g.api.post("/seed", { text: "Chengdu https://www.tiktok.com/@eats/video/9" })).status).toBe(200);
    // The link inside the text is the link it reads.
    expect(reader.calls.at(-1)!.url).toBe("https://www.tiktok.com/@eats/video/9");
    expect((await g.api.post("/seed", { text: "Chengdu again" })).status).toBe(200);
    const third = await g.api.post("/seed", { text: "And again" });
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("ai_limit");
    expect(third.body.error.details).toMatchObject({ kind: "read", limit: 2 });
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
    // A member has their own, bigger allowance.
    const member = await signIn(h.app, "Seed Member");
    expect((await member.api.post("/seed", { text: "Chengdu" })).status).toBe(200);
  });

  it("keeps a long list to 10 places, with the rest waiting for a person", async () => {
    const member = await signIn(h.app, "List Reader");
    const res = await member.api.post<SeedResult>("/seed", { text: "A long list of places to eat in Seoul" });
    expect(res.status).toBe(200);
    expect(res.body.places).toHaveLength(10);
    expect(res.body.more).toHaveLength(15);
    expect(res.body.places[0]!.name).toBe("Seoul place 1");
    expect(res.body.more[0]!.name).toBe("Seoul place 11");
  });

  it("asks for a screenshot when it can't read an Instagram post", async () => {
    const member = await signIn(h.app, "Insta Fan");
    const res = await member.api.post<SeedResult>("/seed", { url: "https://www.instagram.com/p/Cabc123/" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ cities: [], places: [], message: INSTAGRAM_MESSAGE });
    expect(res.body.message).toMatch(/screenshot/i);
  });

  it("reads one screenshot or PDF, with text alongside", async () => {
    const member = await signIn(h.app, "Screenshot Taker");
    const shot = await upload(member.token, [
      { name: "file", filename: "tiktok.jpg", type: "image/jpeg", data: await jpeg() },
      { name: "text", value: "saw this on TikTok" },
    ]);
    expect(shot.status).toBe(200);
    expect(shot.body.cities.map((c) => c.code)).toEqual(["CTU"]);
    const call = reader.calls.at(-1)!;
    expect(call.file).toMatchObject({ name: "tiktok.jpg", mimeType: "image/jpeg" });
    expect(call.text).toBe("saw this on TikTok");

    expect((await upload(member.token, [{ name: "file", filename: "plan.pdf", type: "application/pdf", data: pdf(2) }])).status).toBe(200);
    expect(reader.calls.at(-1)!.file?.mimeType).toBe("application/pdf");
  });

  it("refuses files it can't read, two files, and an empty form", async () => {
    const member = await signIn(h.app, "Bad Uploader");
    const wrong = await upload(member.token, [{ name: "file", filename: "a.gif", type: "image/gif", data: gif() }]);
    expect(wrong.status).toBe(415);
    expect(wrong.body.error?.code).toBe("file_rejected");
    const two = await upload(member.token, [
      { name: "file", filename: "a.jpg", type: "image/jpeg", data: await jpeg() },
      { name: "file", filename: "b.jpg", type: "image/jpeg", data: await jpeg() },
    ]);
    expect(two.status).toBe(413);
    expect((await upload(member.token, [{ name: "text", value: "" }])).status).toBe(400);
    expect((await member.api.post("/seed", {})).status).toBe(400);
    expect((await member.api.post("/seed", { url: "not a link" })).status).toBe(400);
  });
});

describe("POST /trips/:id/seed", () => {
  it("adds a guest's places as ideas on their new trip, with the rest of a long list waiting in the inbox", async () => {
    const g = await newGuest();
    const trip = await g.api.post<{ id: string }>("/trips", { name: "Chengdu food trip", startDate: "2027-10-01" });
    expect(trip.status).toBe(201);
    const place = (name: string) => ({ name, cityCode: "CTU", cityName: "Chengdu", url: null, note: "Worth the queue.", tags: ["food"] });
    const res = await g.api.post<SeedIdeasResult>(`/trips/${trip.body.id}/seed`, {
      places: [place("Shu Jiu Xiang Hotpot"), place("Jinli Street")],
      more: [place("Kuanzhai Alley")],
      url: "https://www.tiktok.com/@eats/video/123",
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ added: 2, waiting: 1 });

    const ideas = (await g.api.get<LibraryActivity[]>(`/cities/CTU/activities?tripId=${trip.body.id}`)).body;
    const titles = ideas.map((a) => a.title);
    expect(titles).toEqual(expect.arrayContaining(["Shu Jiu Xiang Hotpot", "Jinli Street"]));
    expect(titles).not.toContain("Kuanzhai Alley");
    // The post's link names both places, so it goes in each idea's note rather than being its link (two ideas in a
    // city with the same link would be the same idea).
    const jinli = ideas.find((a) => a.title === "Jinli Street")!;
    expect(jinli.url ?? null).toBe(null);
    const comments = (await g.api.get<{ text: string }[]>(`/activities/${jinli.id}/comments`)).body;
    expect(comments.map((c) => c.text).join(" ")).toContain("https://www.tiktok.com/@eats/video/123");

    const inbox = (await g.api.get<InboxResult>(`/trips/${trip.body.id}/inbox`)).body;
    expect(inbox.items.every((i) => i.source === "seed")).toBe(true);
    const waiting = inbox.items.find((i) => i.status === "pending")!;
    expect(waiting.summary).toMatch(/Kuanzhai Alley/);
    expect(waiting.note).toMatch(/long list/);
    // Someone can still add it from the inbox.
    const accepted = await g.api.post(`/inbox/${waiting.id}/accept`, {});
    expect(accepted.body.status).toBe("applied");

    // Sending the same places again doesn't make copies.
    const again = await g.api.post<SeedIdeasResult>(`/trips/${trip.body.id}/seed`, { places: [place("Shu Jiu Xiang Hotpot")] });
    expect(again.status).toBe(201);
    const after = (await g.api.get<LibraryActivity[]>(`/cities/CTU/activities?tripId=${trip.body.id}`)).body;
    expect(after.filter((a) => a.title === "Shu Jiu Xiang Hotpot")).toHaveLength(1);
  });

  it("is for the trip's editors only, and caps the places", async () => {
    const owner = await signIn(h.app, "Seed Owner");
    const outsider = await signIn(h.app, "Seed Outsider");
    const trip = (await owner.api.post<{ id: string }>("/trips", { name: "Seoul", startDate: "2027-10-01" })).body;
    const place = (i: number) => ({ name: `Spot ${i}`, cityCode: "SEL", cityName: "Seoul", url: null, note: null, tags: [] });
    expect((await outsider.api.post(`/trips/${trip.id}/seed`, { places: [place(1)] })).status).toBe(404);
    expect((await owner.api.post(`/trips/${trip.id}/seed`, { places: Array.from({ length: 11 }, (_, i) => place(i)) })).status).toBe(400);
    expect((await owner.api.post<SeedIdeasResult>(`/trips/${trip.id}/seed`, { places: [] })).body).toEqual({ added: 0, waiting: 0 });
  });
});
