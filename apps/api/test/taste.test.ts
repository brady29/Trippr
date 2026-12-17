import type { ActivityPage, MemberTaste, TastePairs, TasteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RoundRequest } from "../src/ai";
import { createScriptedAdapter } from "../src/ai/scripted";
import type { PersonaInput } from "../src/services/taste/persona";
import { client, signIn, startHarness, type Harness } from "./harness";

/** The taste quiz (spec feature 6): saving it, the persona line, what others see, the pairs, the feed and the agent. */

const TRIP = "asia-2027";
let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let friend: Awaited<ReturnType<typeof signIn>>;
const personaCalls: PersonaInput[] = [];
let personaFails = false;
const requests: RoundRequest[] = [];
const model = createScriptedAdapter();
model.script("assistant", (request) => {
  requests.push(request);
  return { text: "Sure." };
});

/** Catalogue places for the pairs and picks, in Tokyo, linked to the seed trip. */
const PLACES = [
  { id: "cat-temple", title: "Sensō-ji", category: "temple_shrine", rank: 1, tag: "culture" },
  { id: "cat-market", title: "Ameyoko Market", category: "market", rank: 2, tag: "food" },
  { id: "cat-museum", title: "Tokyo National Museum", category: "museum", rank: 3, tag: "culture" },
  { id: "cat-bar", title: "Golden Gai", category: "bar", rank: 4, tag: "other" },
  { id: "cat-view", title: "Tokyo Skytree", category: "viewpoint", rank: 5, tag: "nature" },
  { id: "cat-shop", title: "Akihabara", category: "shopping", rank: 6, tag: "other" },
];

beforeAll(async () => {
  h = await startHarness({
    modelAdapter: model,
    personaWriter: {
      async write(input) {
        personaCalls.push(input);
        if (personaFails) throw new Error("model down");
        return "Night-market hunter who'd rather walk than queue";
      },
    },
  });
  owner = await signIn(h.app, "Taste Owner");
  friend = await signIn(h.app, "Taste Friend");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "editor" });
  await friend.api.post(`/invites/${invite.body.token}/accept`);
  await h.db.query(
    `MATCH (t:Trip {id: $trip}), (c:City {code: 'TYO'})
     UNWIND $places AS p
     MERGE (a:Activity {id: p.id})
     SET a.title = p.title, a.category = p.category, a.rank = p.rank, a.catalogue = true, a.listed = true, a.score = 3
     MERGE (a)-[:IN]->(c)
     MERGE (a)-[:FOR]->(t)
     MERGE (tg:Tag {name: p.tag})
     MERGE (a)-[:TAGGED]->(tg)`,
    { trip: TRIP, places: PLACES },
  );
});
afterAll(async () => {
  await h?.close();
});

describe("GET and PUT /me/taste", () => {
  it("is not asked until answered or skipped, and 'Not now' never wipes answers", async () => {
    expect((await owner.api.get<TasteView>("/me/taste")).body).toEqual({ asked: false, taste: null });
    const skipped = await owner.api.put<TasteView>("/me/taste", { skipped: true });
    expect(skipped.body).toMatchObject({ asked: true, taste: { skipped: true, tags: [] } });
    expect(personaCalls).toHaveLength(0);
  });

  it("saves the answers, keeps only catalogue picks and has Gadaboo write the persona line", async () => {
    const res = await owner.api.put<TasteView>("/me/taste", {
      pace: "packed",
      tags: ["food", "nightlife"],
      likes: ["cat-market", "cat-bar", "not-a-place"],
      dislikes: ["cat-temple"],
      diet: ["no_pork"],
      allergies: "peanuts",
      adventurousEating: "anything",
      splurge: ["food"],
      save: ["stays", "food"],
      tone: "short",
    });
    expect(res.status).toBe(200);
    expect(res.body.taste).toMatchObject({
      likes: ["cat-market", "cat-bar"],
      dislikes: ["cat-temple"],
      save: ["stays"],
      persona: "Night-market hunter who'd rather walk than queue",
      personaBy: "gadaboo",
      skipped: false,
    });
    // The model hears the picks, never the food notes.
    expect(personaCalls.at(-1)!.picked.map((p) => p.title)).toEqual(["Ameyoko Market", "Golden Gai"]);
    expect(JSON.stringify(personaCalls.at(-1))).not.toContain("peanuts");
    // Skipping now keeps them.
    expect((await owner.api.put<TasteView>("/me/taste", { skipped: true })).body.taste?.persona).toBe("Night-market hunter who'd rather walk than queue");
  });

  it("keeps the person's own persona, and uses the plain line when the model fails", async () => {
    const own = await friend.api.put<TasteView>("/me/taste", { tags: ["art"], persona: "Gallery goblin" });
    expect(own.body.taste).toMatchObject({ persona: "Gallery goblin", personaBy: "you" });
    personaFails = true;
    const plain = await friend.api.put<TasteView>("/me/taste", { tags: ["art", "culture"], pace: "relaxed", diet: ["vegetarian"], allergies: "shellfish" });
    personaFails = false;
    expect(plain.body.taste?.personaBy).toBe("gadaboo");
    expect(plain.body.taste?.persona).toBeTruthy();
    expect(plain.body.taste?.persona).not.toMatch(/[—–]/);
  });

  it("refuses bad answers and the demo account", async () => {
    expect((await owner.api.put("/me/taste", { tags: ["food", "culture", "history", "nature", "beaches", "art"] })).status).toBe(400);
    const demo = await client(h.app).post("/auth/demo");
    expect((await client(h.app, demo.body.token).put("/me/taste", { tags: ["food"] })).status).toBe(403);
  });
});

describe("what others see", () => {
  it("members see each other's persona, interests and pace, never food notes", async () => {
    const res = await friend.api.get<MemberTaste[]>(`/trips/${TRIP}/tastes`);
    expect(res.status).toBe(200);
    const mine = res.body.find((m) => m.id === owner.id)!;
    expect(mine).toEqual({ id: owner.id, name: "Taste Owner", persona: "Night-market hunter who'd rather walk than queue", tags: ["food", "nightlife"], pace: "packed" });
    expect(JSON.stringify(res.body)).not.toMatch(/peanuts|shellfish|no_pork|vegetarian/);
    const stranger = await signIn(h.app, "Taste Stranger");
    expect((await stranger.api.get(`/trips/${TRIP}/tastes`)).status).toBe(404);
  });
});

describe("this or that", () => {
  it("pairs real catalogue places from one city", async () => {
    const res = await owner.api.get<TastePairs>("/me/taste/pairs");
    expect(res.status).toBe(200);
    expect(res.body.pairs.map((p) => p.question)).toEqual(["A temple or a night market", "A museum or a night out", "A view or the shops"]);
    expect(res.body.pairs[0]).toMatchObject({ a: { id: "cat-temple", cityName: "Tokyo", photo: null }, b: { id: "cat-market" } });
  });
});

describe("the taste in use", () => {
  it("puts ideas that fit the viewer's interests first in the swipe feed", async () => {
    const page = (api = owner.api) => api.get<ActivityPage>(`/trips/${TRIP}/activities/page?city=TYO&scope=catalogue&sort=relevance&limit=6`);
    const mine = (await page()).body.items.map((a) => a.id);
    // Food and nightlife: the market and the bar before the temple that ranks higher.
    expect(mine.indexOf("cat-market")).toBeLessThan(mine.indexOf("cat-temple"));
    expect(mine.indexOf("cat-bar")).toBeLessThan(mine.indexOf("cat-temple"));
    // Art and culture: the museum and temple first.
    const theirs = (await page(friend.api)).body.items.map((a) => a.id);
    expect(theirs.indexOf("cat-museum")).toBeLessThan(theirs.indexOf("cat-market"));
  });

  it("tells the agent the asker's diet, allergies and tone, and only the others' persona and interests", async () => {
    const res = await owner.api.post(`/trips/${TRIP}/assistant`, { message: "Where should we eat in Tokyo?" });
    expect(res.status).toBe(200);
    const system = requests.at(-1)!.instructions.join("\n");
    expect(system).toContain("allergies: peanuts");
    expect(system).toContain("won't eat: no pork");
    expect(system).toContain("short and direct");
    expect(system).toContain("Taste Friend");
    expect(system).not.toContain("shellfish");
  });
});
