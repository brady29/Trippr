import { createHmac } from "node:crypto";
import type { InboxResult, InstagramStatus, LedgerView } from "@trippr/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { instagramRepository } from "../src/repositories/instagram";
import { validSignature } from "../src/routes/instagram";
import { fitMessage, isMetaMediaUrl, type InstagramApi } from "../src/services/instagram/api";
import { inboxMessage, parseInstagramCommand } from "../src/services/instagram/bot";
import { createTokenKeeper } from "../src/services/instagram/token";
import type { Extracted, InboxReader } from "../src/services/inbox/reader";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const APP_SECRET = "instagram-app-secret-0123456789";
const VERIFY = "instagram-verify-0123456789";
const ACCOUNT = "17841400000000001";

/** Stands in for Gemini: returns whatever the test queues next, and keeps what it was given. */
let next: Extracted = { items: [] };
let reads = 0;
let lastText = "";
let lastLinks: { url: string; title: string | null }[] = [];
let lastImages: unknown[] = [];
const fakeReader: InboxReader = {
  name: "gemini",
  async read(message) {
    reads++;
    lastText = message.text;
    lastLinks = message.links.map((l) => ({ url: l.url, title: l.title }));
    lastImages = message.images ?? [];
    return next;
  },
};

/** Records what the bot says instead of calling Instagram. */
const sent: { igsid: string; text: string; replyTo?: string; token: string }[] = [];
const fakeInstagram: InstagramApi = {
  async sendMessage(token, igsid, text, options = {}) {
    sent.push({ igsid, text, replyTo: options.replyTo, token });
  },
  async profile(_token, igsid) {
    return { username: `traveller_${igsid}`, name: "Riley Park" };
  },
  async refreshToken() {
    return "refreshed-token-0123456789-abcdef";
  },
  async downloadImage(url) {
    return Buffer.from(`photo ${url}`);
  },
};

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let mid = 0;

const idea = (title: string) => ({
  kind: "activity" as const,
  summary: `${title}, Tokyo (from Instagram)`,
  expense: null,
  leg: null,
  stay: null,
  activity: { title, cityCode: "TYO", url: "https://www.instagram.com/reel/abc/", tags: [], costCad: null, note: null },
});

type Attachment = { type: string; payload?: Record<string, unknown> };

/** One webhook call carrying one DM from a person to Trippr's account. */
function dm(igsid: string, message: { text?: string; attachments?: Attachment[]; is_echo?: boolean; mid?: string }) {
  return {
    object: "instagram",
    entry: [
      {
        id: ACCOUNT,
        time: Date.now(),
        messaging: [
          {
            sender: { id: message.is_echo ? ACCOUNT : igsid },
            recipient: { id: message.is_echo ? igsid : ACCOUNT },
            timestamp: Date.now(),
            message: { mid: message.mid ?? `m_${++mid}`, ...message },
          },
        ],
      },
    ],
  };
}

const reel = (url: string, title?: string): Attachment => ({ type: "ig_reel", payload: { url, ...(title ? { title } : {}), reel_video_id: "1789" } });

const sign = (raw: string, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;

/** POSTs exactly these bytes, signed (or not), as Meta does. */
const hook = (body: unknown, signature: string | null | "good" = "good") => {
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature) headers["x-hub-signature-256"] = signature === "good" ? sign(raw) : signature;
  return h.app.inject({ method: "POST", url: "/instagram/webhook", payload: raw, headers });
};

const lastReply = (igsid: string) => sent.filter((s) => s.igsid === igsid).at(-1)?.text ?? "";

async function linkAs(who: typeof owner, igsid: string) {
  const code = (await who.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code!;
  await hook(dm(igsid, { text: code }));
  expect(lastReply(igsid)).toContain("Linked to Asia 2027");
}

beforeAll(async () => {
  h = await startHarness({
    inboxReader: fakeReader,
    instagramApi: fakeInstagram,
    env: {
      INSTAGRAM_ACCESS_TOKEN: "server-token-0123456789-abcdef",
      INSTAGRAM_APP_SECRET: APP_SECRET,
      INSTAGRAM_VERIFY_TOKEN: VERIFY,
      INSTAGRAM_USERNAME: "trippr.trips",
      PUBLIC_WEB_URL: "https://trippr.test",
    },
  });
  owner = await signIn(h.app, "Instagram Owner");
  editor = await signIn(h.app, "Instagram Editor");
  viewer = await signIn(h.app, "Instagram Viewer");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  for (const [who, role] of [
    [editor, "editor"],
    [viewer, "viewer"],
  ] as const) {
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role });
    await who.api.post(`/invites/${invite.body.token}/accept`);
  }
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  next = { items: [] };
});

describe("the Instagram webhook", () => {
  it("answers Meta's address check only with the verify token", async () => {
    const ok = await h.app.inject({ method: "GET", url: `/instagram/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=1158201444` });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("1158201444");
    const bad = await h.app.inject({ method: "GET", url: "/instagram/webhook?hub.mode=subscribe&hub.verify_token=wrong-token-0123456&hub.challenge=1" });
    expect(bad.statusCode).toBe(403);
  });

  it("refuses calls that aren't signed with the app secret", async () => {
    expect((await hook(dm("500", { text: "hi" }), null)).statusCode).toBe(403);
    expect((await hook(dm("500", { text: "hi" }), sign("something else"))).statusCode).toBe(403);
    expect((await hook(dm("500", { text: "hi" }), sign(JSON.stringify(dm("500", { text: "hi" })), "another-secret-0123456789"))).statusCode).toBe(403);
    expect(sent.filter((s) => s.igsid === "500")).toEqual([]);
  });
});

describe("the Instagram bot", () => {
  it("gives each editor a link code and a DM link, and keeps viewers out", async () => {
    const status = (await owner.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body;
    expect(status).toMatchObject({ enabled: true, username: "trippr.trips", dmLink: "https://ig.me/m/trippr.trips", accounts: [] });
    expect(status.code).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect((await owner.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code).toBe(status.code);
    const fresh = (await owner.api.post<InstagramStatus>(`/trips/${TRIP}/instagram/code`)).body;
    expect(fresh.code).not.toBe(status.code);
    expect((await viewer.api.get(`/trips/${TRIP}/instagram`)).status).toBe(403);
  });

  it("tells someone who isn't linked how to link, and rejects a bad code", async () => {
    await hook(dm("600", { attachments: [reel("https://www.instagram.com/reel/abc/", "Sunset")] }));
    expect(lastReply("600")).toContain("isn't linked to a trip yet");
    await hook(dm("600", { text: "start not-a-real-code" }));
    expect(lastReply("600")).toContain("That code didn't work");
    expect(reads).toBe(0);
  });

  it("links with the code, then reads a shared Reel's caption and adds the idea", async () => {
    await linkAs(owner, "700");
    const status = (await owner.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body;
    expect(status.accounts).toEqual([expect.objectContaining({ igsid: "700", username: "traveller_700", name: "Riley Park", linkedBy: "Instagram Owner" })]);

    next = { items: [idea("Shibuya Sky")] };
    const call = dm("700", { attachments: [reel("https://www.instagram.com/reel/C9abc/?igsh=xyz", "Best sunset in Tokyo 🌇 Shibuya Sky, book ahead!")] });
    expect((await hook(call)).statusCode).toBe(200);
    expect(lastText).toBe("https://www.instagram.com/reel/C9abc/");
    expect(lastLinks).toEqual([{ url: "https://www.instagram.com/reel/C9abc/", title: "Best sunset in Tokyo 🌇 Shibuya Sky, book ahead!" }]);
    expect(lastReply("700")).toMatch(/^Added: /);
    expect(lastReply("700")).toContain("https://trippr.test/trips/asia-2027/inbox");
    expect(sent.at(-1)?.replyTo).toBe(call.entry[0]!.messaging[0]!.message.mid);
    const inbox = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    expect(inbox.items[0]).toMatchObject({ source: "instagram", status: "applied", from: "@traveller_700", fromName: "Riley Park" });
  });

  it("handles each message once, and ignores its own replies", async () => {
    const before = reads;
    next = { items: [idea("teamLab Planets")] };
    const repeat = dm("700", { mid: "m_repeat", attachments: [reel("https://www.instagram.com/reel/again/", "teamLab")] });
    await hook(repeat);
    await hook(repeat);
    await hook(dm("700", { is_echo: true, text: "Added: teamLab Planets" }));
    expect(reads).toBe(before + 1);
  });

  it("keeps the person's own words with the post, and drops links that aren't instagram.com", async () => {
    next = { items: [] };
    await hook(dm("700", { text: "this ramen place!!", attachments: [{ type: "ig_post", payload: { url: "https://scontent.cdninstagram.com/v/t51/123.jpg", title: "Ichiran Shinjuku" } }] }));
    expect(lastText).toBe("this ramen place!!\n\nCaption of the shared post: Ichiran Shinjuku");
    expect(lastReply("700")).toContain("In the Inbox to check");
  });

  it("asks for a word about the place when a shared post comes with nothing to read", async () => {
    const before = reads;
    await hook(dm("700", { attachments: [{ type: "share", payload: { url: "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1" } }] }));
    expect(lastReply("700")).toContain("didn't tell me what that post is");
    await hook(dm("700", { attachments: [{ type: "audio", payload: { url: "https://cdn.fbsbx.com/a.mp4" } }] }));
    expect(lastReply("700")).toContain("I can read Reels, posts");
    expect(reads).toBe(before);
  });

  it("answers trip, top and help, and unlink stops it", async () => {
    await hook(dm("700", { text: "trip" }));
    expect(lastReply("700")).toContain("You're sending to Asia 2027, as Instagram Owner");
    await hook(dm("700", { text: "/top" }));
    expect(lastReply("700")).toMatch(/favourites|No favourites yet/);
    await hook(dm("700", { text: "help" }));
    expect(lastReply("700")).toContain("Tap Share on a Reel");
    await hook(dm("700", { text: "unlink" }));
    expect(lastReply("700")).toContain("no longer send to Asia 2027");
    expect((await owner.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.accounts).toEqual([]);
  });

  it("holds items for an editor when the member who linked is now a viewer, and an owner can unlink them", async () => {
    await linkAs(editor, "800");
    expect((await owner.api.put(`/trips/${TRIP}/members/${editor.id}`, { role: "viewer" })).status).toBe(200);
    next = { items: [idea("Golden Gai bar crawl")] };
    await hook(dm("800", { attachments: [reel("https://www.instagram.com/reel/golden/", "Golden Gai")] }));
    expect(lastReply("800")).toContain("In the Inbox to check");
    const unlinked = await owner.api.del<InstagramStatus>(`/trips/${TRIP}/instagram/accounts/800`);
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.accounts).toEqual([]);
    expect((await owner.api.put(`/trips/${TRIP}/members/${editor.id}`, { role: "editor" })).status).toBe(200);
  });

  it("reads a receipt photo and records the expense as paid by the member who linked", async () => {
    await linkAs(owner, "900");
    next = {
      items: [{ kind: "expense", summary: "Ramen, 2,400 JPY", leg: null, stay: null, activity: null, expense: { title: "IG ramen", total: 2400, currency: "JPY", date: null, category: "food", note: null } }],
    };
    const url = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=99";
    await hook(dm("900", { attachments: [{ type: "image", payload: { url } }] }));
    expect(lastImages).toEqual([{ name: "photo.jpg", mediaType: "image/jpeg", base64: Buffer.from(`photo ${url}`).toString("base64") }]);
    expect(lastReply("900")).toMatch(/^Added: /);
    const ledger = (await owner.api.get<LedgerView>(`/trips/${TRIP}/expenses`)).body;
    expect(ledger.expenses.find((e) => e.title === "IG ramen")).toMatchObject({ paidBy: owner.id, amount: 2400, currency: "JPY" });
  });

  it("forgets the accounts linked to a trip when the trip is deleted", async () => {
    const made = await owner.api.post<{ id: string }>("/trips", { name: "Short-lived trip", startDate: "2027-10-01" });
    expect(made.status).toBe(201);
    const code = (await owner.api.get<InstagramStatus>(`/trips/${made.body.id}/instagram`)).body.code!;
    await hook(dm("950", { text: code }));
    expect(lastReply("950")).toContain("Linked to Short-lived trip");
    expect((await owner.api.del(`/trips/${made.body.id}`)).status).toBe(204);
    const [row] = await h.db.query<{ n: number }>("MATCH (a:InstagramUser {igsid: '950'}) RETURN count(a) AS n", {});
    expect(Number(row?.n)).toBe(0);
    await hook(dm("950", { text: "trip" }));
    expect(lastReply("950")).toContain("isn't linked to a trip yet");
  });

  it("swaps in a refreshed token once a week, and a new server token wins", async () => {
    // The first message refreshed the server's token (it had no age on record); replies now use the refreshed one.
    expect(sent.at(-1)?.token).toBe("refreshed-token-0123456789-abcdef");
    const log = { warn() {}, info() {} };
    let refreshed = 0;
    const api = { ...fakeInstagram, refreshToken: async () => `refreshed-${++refreshed}-0123456789-abcdef` };
    const keeper = createTokenKeeper(instagramRepository(h.db), "server-token-0123456789-abcdef", api, log);
    // Stored a moment ago: not due.
    await keeper.maybeRefresh();
    expect(refreshed).toBe(0);
    // A week on: due (once a day at most).
    const week = Date.now() + 8 * 24 * 3600_000;
    await keeper.maybeRefresh(week);
    await keeper.maybeRefresh(week + 1000);
    expect(refreshed).toBe(1);
    expect(await keeper.current()).toBe("refreshed-1-0123456789-abcdef");
    // A different token set on the server is used as it is.
    const other = createTokenKeeper(instagramRepository(h.db), "a-new-server-token-0123456789", api, log);
    expect(await other.current()).toBe("a-new-server-token-0123456789");
  });
});

describe("with no Instagram token", () => {
  it("is off: the webhook is missing and the panel says so", async () => {
    const plain = await startHarness();
    try {
      const me = await signIn(plain.app, "Plain Owner");
      await me.api.post(`/invites/${plain.ownerInvite}/accept`);
      expect((await me.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body).toMatchObject({ enabled: false, code: null, dmLink: null });
      expect((await client(plain.app).post("/instagram/webhook", { object: "instagram", entry: [] })).status).toBe(404);
    } finally {
      await plain.close();
    }
  });
});

describe("Instagram helpers", () => {
  it("reads commands and bare link codes", () => {
    expect(parseInstagramCommand("Ab3_x-9QrT2pLm0Z")).toEqual({ name: "link", arg: "Ab3_x-9QrT2pLm0Z" });
    expect(parseInstagramCommand("start Ab3_x-9QrT2pLm0Z")).toEqual({ name: "link", arg: "Ab3_x-9QrT2pLm0Z" });
    expect(parseInstagramCommand("/Trip")).toEqual({ name: "trip", arg: "" });
    expect(parseInstagramCommand("stop")).toEqual({ name: "unlink", arg: "" });
    expect(parseInstagramCommand("start")).toEqual({ name: "help", arg: "" });
    expect(parseInstagramCommand("this place looks amazing")).toBeNull();
  });

  it("puts the words first, then each post's link, with its caption as the link's title", () => {
    expect(inboxMessage("", [{ url: "https://www.instagram.com/reel/a/", caption: "Peak tram" }])).toEqual({
      text: "https://www.instagram.com/reel/a/",
      linkTitles: { "https://www.instagram.com/reel/a/": "Peak tram" },
    });
    expect(inboxMessage("wow", [{ url: null, caption: "Peak tram" }])).toEqual({ text: "wow\n\nCaption of the shared post: Peak tram", linkTitles: {} });
  });

  it("checks Meta's signature over the exact bytes", () => {
    const raw = Buffer.from('{"object":"instagram"}');
    expect(validSignature(raw, sign(raw.toString()), APP_SECRET)).toBe(true);
    expect(validSignature(Buffer.from('{"object": "instagram"}'), sign(raw.toString()), APP_SECRET)).toBe(false);
    expect(validSignature(raw, undefined, APP_SECRET)).toBe(false);
  });

  it("fits replies to Meta's 1000 bytes, and fetches photos only from Meta's hosts", () => {
    expect(fitMessage("short")).toBe("short");
    const long = fitMessage("🌇".repeat(400));
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(1000);
    expect(long.endsWith("…")).toBe(true);
    expect(isMetaMediaUrl("https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1")).toBe(true);
    expect(isMetaMediaUrl("https://scontent-sea1-1.cdninstagram.com/v/a.jpg")).toBe(true);
    expect(isMetaMediaUrl("http://lookaside.fbsbx.com/x")).toBe(false);
    expect(isMetaMediaUrl("https://evil.example/fbsbx.com")).toBe(false);
    expect(isMetaMediaUrl("https://fbsbx.com.evil.example/x")).toBe(false);
  });
});
