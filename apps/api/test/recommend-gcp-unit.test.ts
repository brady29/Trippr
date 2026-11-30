import type { MediaItem } from "@trippr/contracts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { geminiAsk, opinionsFromSwipes, runPersonaSims, type Ask, type SimCard } from "../src/services/gcp/personas";
import { replay } from "../src/services/recommend/replay";
import { localStore } from "../src/services/catalogue/bundle";
import { openOutput } from "../src/services/gcp/output";
import { imageUrls, runPhotoJob, vertexImageEmbedder } from "../src/services/gcp/photo-job";
import { modelUrl, postJson, Spend, SpendCapReached, tokenSource } from "../src/services/gcp/vertex";
import { unit } from "../src/services/recommend/core";
import { FEATURES, buildIndex, features, type PlaceInfo } from "../src/services/recommend/model";
import { createPhotoVectors, encodePhotoRun, readPhotoRun } from "../src/services/recommend/photos";

/** The Google Cloud jobs' pieces, with fakes for every network call. */

const credit = { author: "a", license: "CC BY 4.0", licenseUrl: null, sourceUrl: "https://commons.wikimedia.org/x" };
const image = (url: string): MediaItem => ({ kind: "image", url, width: 960, height: 640, credit }) as unknown as MediaItem;
const quiet = { info: () => {}, warn: () => {} };
const col = (name: (typeof FEATURES)[number]) => FEATURES.indexOf(name);

describe("the Vertex AI client", () => {
  it("builds regional and global model URLs", () => {
    expect(modelUrl({ project: "p", location: "us-central1" }, "m@001", "predict")).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google/models/m@001:predict",
    );
    expect(modelUrl({ project: "p", location: "global" }, "g", "generateContent")).toBe("https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/g:generateContent");
  });

  it("retries rate limits and server errors, then gives up with the API's message", async () => {
    let calls = 0;
    const flaky = (async () => {
      calls++;
      return calls < 3 ? new Response("slow down", { status: 429 }) : new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const token = async () => "t";
    expect(await postJson<{ ok: boolean }>("https://x", {}, { token, fetchImpl: flaky, sleep: async (ms) => void sleeps.push(ms), backoffMs: 10 })).toEqual({ ok: true });
    expect(calls).toBe(3);
    expect(sleeps).toHaveLength(2);
    const bad = (async () => new Response("no such model", { status: 404 })) as unknown as typeof fetch;
    await expect(postJson("https://x", {}, { token, fetchImpl: bad })).rejects.toThrow(/404: no such model/);
  });

  it("uses a fixed token when given, and the metadata server on Cloud Run", async () => {
    expect(await tokenSource({ GCP_ACCESS_TOKEN: " abc " })()).toBe("abc");
    let asked = "";
    const metadata = (async (url: string, init: RequestInit) => {
      asked = `${url} ${(init.headers as Record<string, string>)["Metadata-Flavor"]}`;
      return new Response(JSON.stringify({ access_token: "from-metadata" }));
    }) as unknown as typeof fetch;
    expect(await tokenSource({ CLOUD_RUN_JOB: "job" }, Date.now, metadata)()).toBe("from-metadata");
    expect(asked).toContain("metadata.google.internal");
    expect(asked).toContain("Google");
  });

  it("refuses a call that would cross the spend cap", () => {
    const spend = new Spend(1);
    spend.add(0.9);
    expect(() => spend.reserve(0.05)).not.toThrow();
    expect(() => spend.reserve(0.2)).toThrow(SpendCapReached);
  });

  it("asks the multimodal model for an image embedding of the requested size", async () => {
    let sent: { instances: { image: { bytesBase64Encoded: string; mimeType: string } }[]; parameters: { dimension: number } } | null = null;
    const fake = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ predictions: [{ imageEmbedding: [0.1, 0.2, 0.3] }] }));
    }) as unknown as typeof fetch;
    const embed = vertexImageEmbedder({ vertex: { project: "p", location: "us-central1" }, model: "multimodalembedding@001", dims: 128, token: async () => "t", fetchImpl: fake });
    expect([...(await embed({ bytes: Buffer.from("png"), type: "image/png" }))].map((x) => Math.round(x * 10) / 10)).toEqual([0.1, 0.2, 0.3]);
    expect(sent!.parameters.dimension).toBe(128);
    expect(sent!.instances[0]!.image).toEqual({ bytesBase64Encoded: Buffer.from("png").toString("base64"), mimeType: "image/png" });
  });
});

describe("the photo-embedding job", () => {
  const targets = async () => [{ tripId: "t", activityIds: ["a", "b", "c", "d"] }];
  const media = async (_trip: string, ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, id === "d" ? [] : [image(`https://img/${id}1.jpg`), image(`https://img/${id}2.jpg`), image(`https://img/${id}3.jpg`)]]));
  const fetchImage = async (url: string) => (url.includes("c2") ? null : { bytes: Buffer.from(url), type: "image/jpeg" });
  // Each photo's vector points along its activity's axis, so the averages are easy to check.
  const axis: Record<string, number> = { a: 0, b: 1, c: 2 };
  const embed = async (img: { bytes: Buffer }) => {
    const v = new Float32Array(4);
    v[axis[/img\/(\w)/.exec(img.bytes.toString())![1]!]!] = 1;
    return v;
  };

  it("averages each card's photos, skips cards without any, and counts what failed", async () => {
    const r = await runPhotoJob({ targets, media, fetchImage, embed, spend: new Spend(10), pricePerImage: 0.0001, log: quiet }, { photosPerPlace: 2, concurrency: 2 });
    expect(r.ids).toEqual(["a", "b", "c"]);
    expect([...r.vectors[0]!]).toEqual([1, 0, 0, 0]);
    expect(r).toMatchObject({ places: 4, withoutPhotos: 1, photos: 5, failedPhotos: 1, stoppedByCap: false });
    expect(r.spent).toBeCloseTo(0.0005);
  });

  it("stops at the spend cap, and a dry run embeds nothing", async () => {
    const capped = await runPhotoJob({ targets, media, fetchImage, embed, spend: new Spend(0.00025), pricePerImage: 0.0001, log: quiet }, { photosPerPlace: 3, concurrency: 1 });
    expect(capped.stoppedByCap).toBe(true);
    expect(capped.photos).toBe(2);
    let embedded = 0;
    const dry = await runPhotoJob({ targets, media, fetchImage, embed: async (i) => (embedded++, embed(i)), spend: new Spend(10), pricePerImage: 0.0001, log: quiet }, { dryRun: true });
    expect(embedded).toBe(0);
    expect(dry.photos).toBe(9);
  });

  it("takes photos and clip posters, never the same picture twice", () => {
    const items = [image("u1"), image("u1"), { kind: "video", url: "v", poster: "p1", credit } as unknown as MediaItem, image("u2")];
    expect(imageUrls(items, 5)).toEqual(["u1", "p1", "u2"]);
    expect(imageUrls(items, 2)).toEqual(["u1", "p1"]);
  });
});

describe("photo vectors", () => {
  it("round-trip through a dated run, and the loader serves the latest one", async () => {
    const root = mkdtempSync(join(tmpdir(), "photos-"));
    const out = await openOutput(root);
    for (const [date, ids] of [["2026-11-01", ["old"]], ["2026-11-02", ["a", "b"]]] as const) {
      const files = encodePhotoRun({ model: "m", ids: [...ids], vectors: ids.map((_, i) => Float32Array.from([i + 1, 1, 0])), photos: 3, createdAt: `${date}T00:00:00Z` });
      for (const [name, data] of Object.entries(files)) await out.write(date, name, data);
    }
    const run = await readPhotoRun(localStore(root), "2026-11-02");
    expect(run.size).toBe(2);
    expect(run.unitVector("b")![0]).toBeCloseTo(2 / Math.sqrt(5));
    expect(run.unitVector("nope")).toBeNull();
    const loader = createPhotoVectors({ location: root, log: quiet });
    expect((await loader.get())!.ids).toEqual(["a", "b"]);
    expect(await createPhotoVectors({ location: undefined, log: quiet }).get()).toBeNull();
    // A broken location is logged and treated as no photos.
    const warnings: unknown[] = [];
    expect(await createPhotoVectors({ location: join(root, "missing"), log: { info: () => {}, warn: (o) => void warnings.push(o) } }).get()).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it("feed the model's photo features, leaving the row's own opinion out", () => {
    const place = (id: string, photo: number[] | null): PlaceInfo => ({ id, category: "museum", tags: [], rank: 1, catalogue: true, planned: false, vector: null, photo: photo ? unit(Float32Array.from(photo)) : null });
    const places = new Map([place("liked", [1, 0]), place("lookalike", [0.9, 0.1]), place("other", [0, 1]), place("nophoto", null)].map((p) => [p.id, p]));
    const index = buildIndex([{ userId: "a", placeId: "liked", value: 1, weight: 1, at: "t" }], places);
    expect(features(index, "a", "lookalike")[col("mePhotoLiked")]).toBeGreaterThan(0.9);
    expect(features(index, "a", "other")[col("mePhotoLiked")]).toBeCloseTo(0);
    expect(features(index, "a", "liked")[col("mePhotoLiked")]).toBe(0); // its own yes is left out
    expect(features(index, "a", "nophoto")[col("noPhoto")]).toBe(1);
    expect(features(index, "b", "lookalike")[col("groupPhoto")]).toBeGreaterThan(0.9); // what the others liked
  });
});

describe("persona simulations", () => {
  const cards: SimCard[] = ["TYO", "OSA"].flatMap((city) =>
    ["museum", "restaurant", "park_garden"].flatMap((category, k) =>
      [1, 2, 3].map((n) => ({ id: `${city}-${category}-${n}`, title: `${category} ${n}`, city, category, rank: k * 3 + n, summary: "A place.", price: "$", durationMin: 60, bestTime: "any" })),
    ),
  );
  const loves = ["museum", "restaurant", "park_garden"];
  // A scripted "model": member i of a group loves loves[i % 3] and says no to the rest.
  const fakeAsk: Ask = async ({ prompt, parse }) => {
    if (prompt.startsWith("Invent")) {
      const n = Number(/group of (\d+)/.exec(prompt)![1]);
      return { value: parse.parse({ members: Array.from({ length: n }, (_, i) => ({ name: `P${i}`, description: `Loves ${loves[i % 3]} and little else.` })) }), usd: 0.01 };
    }
    const love = /Loves (\w+)/.exec(prompt)![1]!;
    const ids = [...prompt.matchAll(/id (\S+);/g)].map((m) => m[1]!);
    return { value: parse.parse({ decisions: ids.map((id) => ({ id, decision: id.includes(love) ? (id.endsWith("-1") ? "must" : "yes") : "no" })) }), usd: 0.002 };
  };

  it("makes groups, deals each member sessions of cards and records their decisions with the group's tally", async () => {
    const prompts: string[] = [];
    const ask: Ask = async (r) => (prompts.push(r.prompt), fakeAsk(r));
    const r = await runPersonaSims({ ask, spend: new Spend(10), log: quiet }, cards, { groups: 2, members: 3, sessions: 2, cardsPerSession: 4, concurrency: 1 });
    expect(r.groups).toHaveLength(2);
    expect(r.groups[0]!.members.map((m) => m.id)).toEqual(["g1-m1", "g1-m2", "g1-m3"]);
    expect(r.swipes.length).toBe(2 * 3 * 2 * 4);
    expect(r.swipes.every((s) => s.cardId.includes(/Loves (\w+)/.exec(r.groups.find((g) => g.id === s.groupId)!.members.find((m) => m.id === s.userId)!.description)![1]!) === (s.decision !== "no"))).toBe(true);
    expect(prompts.some((p) => /group so far: \d+ yes, \d+ no/.test(p))).toBe(true);
    expect(r.spent).toBeCloseTo(0.02 + 12 * 0.002); // 2 group calls, 2 groups x 3 members x 2 sessions swipe calls
    // No member sees a card twice.
    const pairs = r.swipes.map((s) => `${s.userId}|${s.cardId}`);
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("stops at the spend cap with what it has, and turns swipes into opinions", async () => {
    const spend = new Spend(0.05);
    const capped: Ask = async (r) => {
      spend.reserve(0.01);
      return fakeAsk(r);
    };
    const r = await runPersonaSims({ ask: capped, spend, log: quiet }, cards, { groups: 2, members: 3, sessions: 4, cardsPerSession: 4, concurrency: 1 });
    expect(r.stoppedByCap).toBe(true);
    expect(r.spent).toBeLessThanOrEqual(0.05);
    const opinions = opinionsFromSwipes([
      { groupId: "g", userId: "u", cardId: "a", decision: "must", at: "t1" },
      { groupId: "g", userId: "u", cardId: "b", decision: "skip", at: "t2" },
      { groupId: "g", userId: "u", cardId: "c", decision: "no", at: "t3" },
    ]);
    expect(opinions).toEqual([
      { userId: "u", placeId: "a", value: 1, weight: 2, at: "t1" },
      { userId: "u", placeId: "c", value: -1, weight: 1, at: "t3" },
    ]);
  });

  it("on scripted personas, the learned model predicts their next swipes far better than the catalogue's ranking", async () => {
    const many: SimCard[] = ["TYO", "OSA", "KYO"].flatMap((city) =>
      ["museum", "restaurant", "park_garden"].flatMap((category, k) =>
        Array.from({ length: 6 }, (_, n) => ({ id: `${city}-${category}-${n + 1}`, title: `${category}`, city, category, rank: k * 6 + n + 1, summary: null, price: null, durationMin: null, bestTime: null })),
      ),
    );
    const r = await runPersonaSims({ ask: fakeAsk, spend: new Spend(10), log: quiet }, many, { groups: 1, members: 3, sessions: 6, cardsPerSession: 6, concurrency: 1 });
    const places = many.map((c) => ({ id: c.id, city: c.city, category: c.category, tags: [], rank: c.rank, catalogue: true, planned: false, vector: null }));
    const report = replay(opinionsFromSwipes(r.swipes), places, { warmup: 20, block: 10 });
    const auc = (m: string) => report.rows.find((row) => row.method === m)!.auc!;
    expect(auc("learned model")).toBeGreaterThan(0.85);
    expect(auc("learned model")).toBeGreaterThan(auc("catalogue rank") + 0.2);
  });
});

describe("geminiAsk", () => {
  const prices = { input: 0.3, output: 2.5 };
  const answer = (text: string, usage = { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 100 }) =>
    (async (_url: string, init: RequestInit) => {
      lastBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: usage }));
    }) as unknown as typeof fetch;
  let lastBody: { generationConfig: { responseMimeType: string; thinkingConfig?: unknown }; systemInstruction: unknown } | null = null;
  const request = { system: "s", prompt: "p", schema: { type: "OBJECT" }, parse: z.object({ ok: z.boolean() }) };

  it("asks for JSON, prices the answer from its token counts (thinking billed as output) and checks it", async () => {
    const spend = new Spend(1);
    const ask = geminiAsk({ vertex: { project: "p", location: "us-central1" }, model: "gemini-x", token: async () => "t", spend, prices, thinkingBudget: 0, fetchImpl: answer('{"ok":true}') });
    const r = await ask(request);
    expect(r.value).toEqual({ ok: true });
    expect(r.usd).toBeCloseTo((1000 / 1e6) * 0.3 + (300 / 1e6) * 2.5);
    expect(lastBody!.generationConfig.responseMimeType).toBe("application/json");
    expect(lastBody!.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it("refuses a call over the cap, and charges a bad answer before rejecting it", async () => {
    await expect(geminiAsk({ vertex: { project: "p", location: "us-central1" }, model: "g", token: async () => "t", spend: new Spend(0), prices, fetchImpl: answer("{}") })(request)).rejects.toThrow(SpendCapReached);
    const spend = new Spend(1);
    const bad = geminiAsk({ vertex: { project: "p", location: "us-central1" }, model: "g", token: async () => "t", spend, prices, fetchImpl: answer('{"ok":"yes"}') });
    await expect(bad(request)).rejects.toThrow(/did not match/);
    expect(spend.spent).toBeGreaterThan(0);
    await expect(geminiAsk({ vertex: { project: "p", location: "us-central1" }, model: "g", token: async () => "t", spend, prices, fetchImpl: answer("not json") })(request)).rejects.toThrow(/not JSON/);
  });
});
