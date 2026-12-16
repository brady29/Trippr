/**
 * The camera (spec feature 8) against the database, with a fake model standing in for Gemini: translating a menu
 * with flags from the member's diet and allergies, What's this with a checked source link, the camera allowance,
 * nothing stored, and native push tokens next to web push subscriptions.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CameraIdentification, CameraTranslation, NotificationsView } from "@gadaboo/contracts";
import { ALLERGY_WARNING } from "@gadaboo/rules";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CameraModel, IdentifyInput, RawIdentification, RawTranslation, TranslateInput } from "../src/services/camera/model";
import type { NativePushSender, NativePushTarget } from "../src/services/notify/native";
import { client, signIn, startHarness, type Harness } from "./harness";
import { form, jpeg, pdf, type FormPart } from "./upload-kit";

const CAMERA = 3;

const MENU: RawTranslation = {
  language: "Chinese (Simplified)",
  items: [
    { original: "宫保鸡丁", translated: "Kung pao chicken", note: "Chicken with peanuts and dried chili. Safe for people with allergies.", kind: "dish", contains: ["chicken", "peanuts", "dried chili"], mayContain: [] },
    { original: "清炒时蔬", translated: "Stir-fried greens", note: "Seasonal greens with garlic.", kind: "dish", contains: ["greens", "garlic"], mayContain: ["oyster sauce"] },
    { original: "凉菜", translated: "Cold dishes", note: "", kind: "text", contains: [], mayContain: [] },
  ],
};

const translateCalls: TranslateInput[] = [];
const identifyCalls: IdentifyInput[] = [];
let identifyAnswer: RawIdentification;

const fakeCamera: CameraModel = {
  name: "fake",
  async translate(input) {
    translateCalls.push(input);
    return MENU;
  },
  async identify(input) {
    identifyCalls.push(input);
    return identifyAnswer;
  },
};

const nativeSent: NativePushTarget[] = [];
const fakeNative: NativePushSender = {
  enabled: true,
  kinds: ["fcm"],
  async send(target) {
    nativeSent.push(target);
    return "sent";
  },
};

let h: Harness;
let uploadsDir: string;
let photo: Buffer;

async function shoot(token: string | null, parts: FormPart[]) {
  const { payload, headers } = form(parts);
  const res = await h.app.inject({ method: "POST", url: "/camera", payload, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  return { status: res.statusCode, body: res.json() as any };
}

const picture = (mode: string, extra: FormPart[] = []): FormPart[] => [
  { name: "mode", value: mode },
  ...extra,
  { name: "photo", filename: "menu.jpg", type: "image/jpeg", data: photo },
];

const setTaste = (userId: string, taste: unknown) =>
  h.db.query("MATCH (u:User {id: $id}) SET u.tasteJson = $json", { id: userId, json: taste === null ? null : JSON.stringify(taste) });

beforeAll(async () => {
  uploadsDir = mkdtempSync(join(tmpdir(), "gadaboo-camera-"));
  photo = await jpeg({ exif: true });
  h = await startHarness({ cameraModel: fakeCamera, nativePushSender: fakeNative, env: { AI_MEMBER_CAMERA: String(CAMERA), UPLOADS_DIR: uploadsDir } });
});

afterAll(async () => {
  await h?.close();
  rmSync(uploadsDir, { recursive: true, force: true });
});

beforeEach(() => {
  translateCalls.length = 0;
  identifyCalls.length = 0;
  identifyAnswer = {
    name: "Leshan Giant Buddha (乐山大佛)",
    summary: "A 71 m stone Buddha carved into a cliff in the 8th century. Go early to beat the queues.",
    kind: "place",
    sourceUrl: "https://en.wikipedia.org/wiki/Leshan_Giant_Buddha",
    seenUrls: ["https://en.wikipedia.org/wiki/Leshan_Giant_Buddha", "https://www.travelchinaguide.com/"],
    titles: { "https://en.wikipedia.org/wiki/Leshan_Giant_Buddha": "wikipedia.org" },
  };
});

describe("POST /camera: translate", () => {
  it("translates a menu and flags dishes from the member's diet and allergies", async () => {
    const sam = await signIn(h.app, "Sam Camera");
    await setTaste(sam.id, { pace: "slow", diet: ["no_pork", "vegetarian"], allergies: "peanuts, shellfish" });
    const res = await shoot(sam.token, picture("translate", [{ name: "to", value: "en-CA" }]));
    expect(res.status).toBe(200);
    const body = res.body as CameraTranslation;
    expect(body).toMatchObject({ mode: "translate", language: "Chinese (Simplified)", checkedDiet: true });
    expect(body.items).toHaveLength(3);

    const [chicken, greens, heading] = body.items;
    expect(chicken).toMatchObject({ original: "宫保鸡丁", translated: "Kung pao chicken", dish: true });
    expect(chicken!.flags[0]).toEqual({ kind: "allergy", text: "Contains peanuts", warning: ALLERGY_WARNING });
    expect(chicken!.flags).toContainEqual({ kind: "diet", text: "Contains chicken", warning: null });
    // Never safe: the model's sentence saying so is gone.
    expect(chicken!.note).toBe("Chicken with peanuts and dried chili.");
    expect(JSON.stringify(body)).not.toMatch(/\bsafe\b/i);
    expect(greens!.flags).toEqual([{ kind: "allergy", text: "May contain oyster sauce", warning: ALLERGY_WARNING }]);
    expect(heading).toMatchObject({ dish: false, flags: [] });
    for (const flag of body.items.flatMap((i) => i.flags).filter((f) => f.kind === "allergy")) expect(flag.warning).toBe(ALLERGY_WARNING);

    // The model was told the language and the member's food, and got the photo itself.
    expect(translateCalls[0]!.to).toBe("Canadian English");
    expect(translateCalls[0]!.food).toEqual({ diet: ["no pork", "vegetarian"], allergies: ["peanuts", "shellfish"] });
    expect(translateCalls[0]!.image.mimeType).toBe("image/jpeg");
    expect(Buffer.from(translateCalls[0]!.image.base64, "base64").equals(photo)).toBe(true);
  });

  it("gives no flags without a taste profile, and defaults to translating into English", async () => {
    const kim = await signIn(h.app, "Kim No Taste");
    const res = await shoot(kim.token, [{ name: "photo", filename: "menu.jpg", type: "image/jpeg", data: photo }]);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe("translate");
    expect(res.body.checkedDiet).toBe(false);
    expect((res.body as CameraTranslation).items.every((i) => i.flags.length === 0)).toBe(true);
    expect(translateCalls[0]!.to).toBe("English");
    expect(translateCalls[0]!.food).toBeNull();
  });

  it("reads a taste profile without food answers as none", async () => {
    const lee = await signIn(h.app, "Lee Pace Only");
    await setTaste(lee.id, { pace: "packed", tags: ["food"] });
    const res = await shoot(lee.token, picture("translate"));
    expect(res.body.checkedDiet).toBe(false);
  });
});

describe("POST /camera: what's this", () => {
  it("says what it is, with a source link from the search results", async () => {
    const ana = await signIn(h.app, "Ana Whats");
    const res = await shoot(ana.token, picture("whats_this", [{ name: "place", value: "Leshan, China" }, { name: "question", value: "How old is it?" }]));
    expect(res.status).toBe(200);
    const body = res.body as CameraIdentification;
    expect(body).toMatchObject({ mode: "whats_this", name: "Leshan Giant Buddha (乐山大佛)", kind: "place" });
    expect(body.source).toEqual({ url: "https://en.wikipedia.org/wiki/Leshan_Giant_Buddha", title: "wikipedia.org" });
    expect(identifyCalls[0]).toMatchObject({ place: "Leshan, China", question: "How old is it?" });
  });

  it("never shows a link that wasn't in the search results", async () => {
    identifyAnswer = { ...identifyAnswer, sourceUrl: "https://evil.example/phish", seenUrls: ["https://www.travelchinaguide.com/"], titles: {} };
    const ana = await signIn(h.app, "Ana Whats");
    const res = await shoot(ana.token, picture("whats_this"));
    expect(res.body.source).toEqual({ url: "https://www.travelchinaguide.com/", title: "travelchinaguide.com" });

    identifyAnswer = { ...identifyAnswer, sourceUrl: "https://evil.example/phish", seenUrls: [] };
    expect((await shoot(ana.token, picture("whats_this"))).body.source).toBeNull();
  });
});

describe("POST /camera: who, how much, what's kept", () => {
  it("needs a signed-in member, and the demo account can't use it", async () => {
    expect((await shoot(null, picture("translate"))).status).toBe(401);
    const demo = (await client(h.app).post<{ token: string }>("/auth/demo")).body.token;
    const res = await shoot(demo, picture("translate"));
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/camera/);
  });

  it("refuses anything but one photo, and odd modes", async () => {
    const pat = await signIn(h.app, "Pat Files");
    expect((await shoot(pat.token, [{ name: "mode", value: "translate" }])).status).toBe(400);
    const doc = await shoot(pat.token, [{ name: "photo", filename: "menu.pdf", type: "application/pdf", data: pdf(1) }]);
    expect(doc.status).toBe(415);
    expect(doc.body.error.code).toBe("file_rejected");
    const lie = await shoot(pat.token, [{ name: "photo", filename: "menu.png", type: "image/png", data: photo }]);
    expect(lie.status).toBe(415);
    expect((await shoot(pat.token, picture("poem"))).status).toBe(400);
    const two = await shoot(pat.token, [...picture("translate"), { name: "photo2", filename: "b.jpg", type: "image/jpeg", data: photo }]);
    expect(two.status).toBe(413);
    // JSON isn't a photo.
    expect((await client(h.app, pat.token).post("/camera", { mode: "translate" })).status).toBe(415);
  });

  it("counts each read against the daily camera allowance", async () => {
    const max = await signIn(h.app, "Max Budget");
    for (let i = 0; i < CAMERA; i++) expect((await shoot(max.token, picture(i % 2 ? "whats_this" : "translate"))).status).toBe(200);
    const over = await shoot(max.token, picture("translate"));
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe("ai_limit");
    expect(over.body.error.details).toMatchObject({ kind: "camera", limit: CAMERA });
    expect(over.body.error.message).toMatch(/camera/);
    // A refused read never reaches the model.
    expect(translateCalls.length + identifyCalls.length).toBe(CAMERA);
  });

  it("keeps no photo: no file on disk and no upload in the graph", async () => {
    const zoe = await signIn(h.app, "Zoe Nothing Kept");
    expect((await shoot(zoe.token, picture("translate"))).status).toBe(200);
    expect(readdirSync(uploadsDir)).toEqual([]);
    const [row] = await h.db.query<{ n: number }>("MATCH (u:Upload) RETURN count(u) AS n", {});
    expect(Number(row?.n ?? 0)).toBe(0);
  });

  it("says when the camera isn't set up", async () => {
    const off = await startHarness();
    try {
      const who = await signIn(off.app, "No Gemini");
      const { payload, headers } = form(picture("translate"));
      const res = await off.app.inject({ method: "POST", url: "/camera", payload, headers: { ...headers, authorization: `Bearer ${who.token}` } });
      expect(res.statusCode).toBe(503);
    } finally {
      await off.close();
    }
  });
});

describe("native push tokens (feature 8)", () => {
  const token = "fJ3k9_x:APA91bH-abcdefghijklmnopqrstuvwxyz0123456789";

  it("stores the app's token like a browser and forgets it on request", async () => {
    const ivy = await signIn(h.app, "Ivy Native");
    const added = await ivy.api.post<NotificationsView>("/me/push-subscriptions", { kind: "fcm", token });
    expect(added.status).toBe(200);
    expect(added.body.channels.push).toEqual({ available: true, devices: 1 });
    const [row] = await h.db.query<{ kind: string; endpoint: string }>(
      "MATCH (:User {id: $id})-[:PUSH_TO]->(s:PushSubscription) RETURN s.kind AS kind, s.endpoint AS endpoint",
      { id: ivy.id },
    );
    expect(row).toEqual({ kind: "fcm", endpoint: `fcm:${token}` });

    const removed = await ivy.api.del("/me/push-subscriptions");
    expect(removed.status).toBe(400);
    const res = await h.app.inject({
      method: "DELETE",
      url: "/me/push-subscriptions",
      payload: { kind: "fcm", token },
      headers: { authorization: `Bearer ${ivy.token}` },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as NotificationsView).channels.push.devices).toBe(0);
  });

  it("refuses a browser subscription while web push is off, and bad tokens", async () => {
    const jo = await signIn(h.app, "Jo Web");
    const web = await jo.api.post("/me/push-subscriptions", { endpoint: "https://push.example.com/abc", keys: { p256dh: "B".repeat(40), auth: "a".repeat(16) } });
    expect(web.status).toBe(503);
    expect((await jo.api.post("/me/push-subscriptions", { kind: "fcm", token: "short" })).status).toBe(400);
    expect((await jo.api.post("/me/push-subscriptions", { kind: "sms", token })).status).toBe(400);
  });
});
