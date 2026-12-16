import { createHmac } from "node:crypto";
import type { InboxResult, InstagramStatus, LedgerView } from "@gadaboo/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { instagramRepository, newLinkCode } from "../src/repositories/instagram";
import { validSignature } from "../src/routes/instagram";
import { createInstagramApi, fitMessage, isMetaMediaUrl, type InstagramApi } from "../src/services/instagram/api";
import { inboxMessage, parseInstagramCommand } from "../src/services/instagram/bot";
import { createTokenKeeper, openToken, sealToken } from "../src/services/instagram/token";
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
/** When set, the reader waits for it: a slow read, as with a long place lookup. */
let gate: Promise<void> | null = null;
const fakeReader: InboxReader = {
  name: "gemini",
  async read(message) {
    if (gate) await gate;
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
    return { token: "refreshed-token-0123456789-abcdef", expiresIn: 60 * 24 * 3600 };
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

/** One webhook call carrying one DM from a person to Gadaboo's account. */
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
  expect(lastReply(igsid)).toContain("Linked to Sample trip: East Asia");
}

beforeAll(async () => {
  h = await startHarness({
    inboxReader: fakeReader,
    instagramApi: fakeInstagram,
    env: {
      INSTAGRAM_ACCESS_TOKEN: "server-token-0123456789-abcdef",
      INSTAGRAM_APP_SECRET: APP_SECRET,
      INSTAGRAM_VERIFY_TOKEN: VERIFY,
      INSTAGRAM_USERNAME: "gadaboo.trips",
      // Long enough that each message is handled before the webhook answers, on Neo4j too; the slow-message test shortens it.
      INSTAGRAM_WEBHOOK_WAIT_MS: "15000",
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
  gate = null;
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
    expect(status).toMatchObject({ enabled: true, username: "gadaboo.trips", dmLink: "https://ig.me/m/gadaboo.trips", accounts: [] });
    expect(status.code).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect((await owner.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code).toBe(status.code);
    const fresh = (await owner.api.post<InstagramStatus>(`/trips/${TRIP}/instagram/code`)).body;
    expect(fresh.code).not.toBe(status.code);
    expect((await viewer.api.get(`/trips/${TRIP}/instagram`)).status).toBe(403);
  });

  it("tells someone who isn't linked how to link once a day, and rejects a bad code", async () => {
    await hook(dm("600", { attachments: [reel("https://www.instagram.com/reel/abc/", "Sunset")] }));
    expect(lastReply("600")).toContain("isn't linked to a trip yet");
    await hook(dm("600", { text: "hello?" }));
    expect(sent.filter((s) => s.igsid === "600")).toHaveLength(1);
    await hook(dm("600", { text: "start not-a-real-code" }));
    expect(lastReply("600")).toContain("That code didn't work");
    expect(reads).toBe(0);
  });

  it("stays quiet to a stranger who floods the account", async () => {
    for (let i = 0; i < 35; i++) await hook(dm("640", { text: `hello ${i}` }));
    expect(sent.filter((s) => s.igsid === "640")).toHaveLength(1);
  });

  it("ignores story mentions and replies to the account's stories", async () => {
    await hook(dm("610", { attachments: [{ type: "story_mention", payload: { url: "https://lookaside.fbsbx.com/s/1" } }] }));
    await hook({ ...dm("610", { text: "love this" }), entry: [{ id: ACCOUNT, messaging: [{ sender: { id: "610" }, recipient: { id: ACCOUNT }, message: { mid: "m_story_reply", text: "love this", reply_to: { story: { url: "https://lookaside.fbsbx.com/s/2", id: "9" } } } }] }] });
    expect(sent.filter((s) => s.igsid === "610")).toEqual([]);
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
    expect(inbox.items[0]).toMatchObject({
      source: "instagram",
      status: "applied",
      from: "@traveller_700",
      fromName: "Riley Park",
      // The caption stays with the item for whoever checks the Inbox.
      subject: "Best sunset in Tokyo 🌇 Shibuya Sky, book ahead!",
    });
  });

  it("uses each link code once, and a code a week old has run out", async () => {
    const code = (await editor.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code!;
    await hook(dm("720", { text: code }));
    expect(lastReply("720")).toContain("Linked to Sample trip: East Asia");
    // Someone else who saw the same code can't link theirs.
    await hook(dm("721", { text: code }));
    expect(lastReply("721")).toContain("That code didn't work");
    const fresh = (await editor.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code!;
    expect(fresh).not.toBe(code);
    // Eight days on, the new code is no good either, and the panel makes another.
    await h.db.query("MATCH (:User {id: $id})-[c:INSTAGRAM_CODE]->(:Trip {id: $trip}) SET c.at = $old", {
      id: editor.id,
      trip: TRIP,
      old: new Date(Date.now() - 8 * 24 * 3600_000).toISOString(),
    });
    await hook(dm("722", { text: fresh }));
    expect(lastReply("722")).toContain("That code didn't work");
    expect((await editor.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code).not.toBe(fresh);
    expect((await editor.api.del(`/trips/${TRIP}/instagram/accounts/720`)).status).toBe(200);
  });

  it("links one account when two race with the same code, and finds a code inside a sentence", async () => {
    const code = (await editor.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code!;
    await Promise.all([hook(dm("730", { text: code })), hook(dm("731", { text: code }))]);
    const linked = ["730", "731"].filter((id) => lastReply(id).includes("Linked to Sample trip: East Asia"));
    expect(linked).toHaveLength(1);
    expect((await editor.api.del(`/trips/${TRIP}/instagram/accounts/${linked[0]}`)).status).toBe(200);

    // Eight claims of one code at the same moment: exactly one gets it.
    const repo = instagramRepository(h.db);
    for (let round = 0; round < 3; round++) {
      const raced = newLinkCode();
      await repo.setCode(TRIP, editor.id, raced);
      const claims = await Promise.all(Array.from({ length: 8 }, () => repo.claimCode(raced)));
      expect(claims.filter(Boolean)).toHaveLength(1);
    }

    const next = (await editor.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code!;
    await hook(dm("732", { text: `hi! my code is ${next}, thanks` }));
    expect(lastReply("732")).toContain("Linked to Sample trip: East Asia");
    expect((await editor.api.del(`/trips/${TRIP}/instagram/accounts/732`)).status).toBe(200);
  });

  it("keeps a message's claim while it runs, and gives up a cut-off one only when done", async () => {
    const repo = instagramRepository(h.db);
    const kept = { event: "{}", accountId: ACCOUNT };
    const t = Date.now();
    expect(await repo.claim("m_cut", kept, t)).toBe(true);
    // Still being handled: a resend changes nothing.
    expect(await repo.claim("m_cut", kept, t + 1000)).toBe(false);
    // Still running at 2 minutes (it refreshes its claim), so not cut off at 4.
    await repo.touch("m_cut", t + 2 * 60_000);
    expect(await repo.claim("m_cut", kept, t + 4 * 60_000)).toBe(false);
    expect((await repo.unfinished(t + 4 * 60_000)).map((m) => m.mid)).not.toContain("m_cut");
    // Nothing for 3 minutes after that: it was cut off, and can be handled again.
    expect((await repo.unfinished(t + 6 * 60_000)).map((m) => m.mid)).toContain("m_cut");
    expect(await repo.claim("m_cut", kept, t + 6 * 60_000)).toBe(true);
    await repo.done("m_cut");
    expect(await repo.claim("m_cut", kept, t + 20 * 60_000)).toBe(false);
    expect((await repo.unfinished(t + 20 * 60_000)).map((m) => m.mid)).not.toContain("m_cut");
  });

  it("finishes a Reel an earlier instance stopped part way through, without Meta resending it", async () => {
    const repo = instagramRepository(h.db);
    // Claimed five minutes ago and never done: the instance handling it stopped after answering Meta.
    const event = dm("700", { mid: "m_lost", attachments: [reel("https://www.instagram.com/reel/lost/", "Lost and found")] }).entry[0]!.messaging[0]!;
    await repo.claim("m_lost", { event: JSON.stringify(event), accountId: ACCOUNT }, Date.now() - 5 * 60_000);
    next = { items: [idea("Lost and found")] };
    const before = reads;
    // The sweep runs after the next webhook call (at most once a minute: the one at startup was under a minute ago).
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 60_000 });
    try {
      await hook(dm("700", { text: "trip" }));
    } finally {
      vi.useRealTimers();
    }
    await expect.poll(() => reads, { timeout: 10_000 }).toBe(before + 1);
    expect(lastLinks).toEqual([{ url: "https://www.instagram.com/reel/lost/", title: "Lost and found" }]);
    await expect.poll(() => lastReply("700"), { timeout: 10_000 }).toMatch(/^Added: /);
    expect((await repo.unfinished(Date.now() + 10 * 60_000)).map((m) => m.mid)).not.toContain("m_lost");
  });

  it("tells a linked member once a minute that it skipped what was over the limit", async () => {
    await linkAs(editor, "760");
    for (let i = 0; i < 34; i++) await hook(dm("760", { text: "help" }));
    expect(sent.filter((s) => s.igsid === "760" && s.text.includes("so I skipped some"))).toHaveLength(1);
    expect((await editor.api.del(`/trips/${TRIP}/instagram/accounts/760`)).status).toBe(200);
  });

  it("doesn't take an ordinary long word for a code", async () => {
    expect(parseInstagramCommand("responsibilities", true)).toBeNull();
    expect(parseInstagramCommand("responsibilities")).toEqual({ name: "link", arg: "responsibilities" });
    expect(parseInstagramCommand("Ab3_x-9QrT2pLm0Z", true)).toEqual({ name: "link", arg: "Ab3_x-9QrT2pLm0Z" });
    // A stranger's long word isn't a code either, so it gets no "didn't work" reply.
    await hook(dm("650", { text: "hello" }));
    await hook(dm("650", { text: "I love the responsibilities of planning" }));
    expect(sent.filter((s) => s.igsid === "650")).toHaveLength(1);
  });

  it("answers Meta quickly when a message is slow, and finishes it afterwards", async () => {
    let open!: () => void;
    gate = new Promise((done) => (open = done));
    next = { items: [idea("Slow ramen")] };
    const before = reads;
    const started = Date.now();
    // The app reads the wait from this same config object on each call.
    const config = h.config as { INSTAGRAM_WEBHOOK_WAIT_MS: number };
    config.INSTAGRAM_WEBHOOK_WAIT_MS = 1000;
    try {
      expect((await hook(dm("700", { attachments: [reel("https://www.instagram.com/reel/slow/", "Slow ramen")] }))).statusCode).toBe(200);
    } finally {
      config.INSTAGRAM_WEBHOOK_WAIT_MS = 15_000;
    }
    expect(Date.now() - started).toBeLessThan(5000);
    expect(reads).toBe(before);
    const replies = sent.length;
    open();
    // Read after the answer, and the bot still replies.
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(replies + 1);
    expect(reads).toBe(before + 1);
    expect(lastLinks).toEqual([{ url: "https://www.instagram.com/reel/slow/", title: "Slow ramen" }]);
    expect(lastReply("700")).toMatch(/^Added: /);
  });

  it("says so when linking fails after the code was used, and the member's code is new", async () => {
    const code = (await editor.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code!;
    // Fail the link query itself, as if the graph were briefly unavailable.
    const original = h.db.query.bind(h.db);
    const spy = vi.spyOn(h.db, "query").mockImplementation(async (text: string, ...rest: unknown[]) => {
      if (text.includes("MERGE (a:InstagramUser")) throw new Error("graph unavailable");
      return (original as (t: string, ...r: unknown[]) => Promise<unknown[]>)(text, ...rest) as never;
    });
    try {
      await hook(dm("740", { text: code }));
    } finally {
      spy.mockRestore();
    }
    expect(lastReply("740")).toContain("Something went wrong linking your account");
    expect((await editor.api.get<InstagramStatus>(`/trips/${TRIP}/instagram`)).body.code).not.toBe(code);
  });

  it("handles the good messages of a batch when one of them can't be read", async () => {
    next = { items: [idea("Batch survivor")] };
    const good = dm("700", { attachments: [reel("https://www.instagram.com/reel/batch/", "Batch survivor")] });
    const body = { ...good, entry: [{ ...good.entry[0]!, messaging: [{ sender: { id: 700 }, message: "not a message" }, ...good.entry[0]!.messaging] }] };
    const before = reads;
    expect((await hook(body)).statusCode).toBe(200);
    expect(reads).toBe(before + 1);
    expect(lastLinks).toEqual([{ url: "https://www.instagram.com/reel/batch/", title: "Batch survivor" }]);
    expect(lastReply("700")).toMatch(/^Added: /);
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
    expect(lastReply("700")).toContain("You're sending to Sample trip: East Asia, as Instagram Owner");
    await hook(dm("700", { text: "/top" }));
    expect(lastReply("700")).toMatch(/favourites|No favourites yet/);
    await hook(dm("700", { text: "help" }));
    expect(lastReply("700")).toContain("Tap Share on a Reel");
    await hook(dm("700", { text: "unlink" }));
    expect(lastReply("700")).toContain("no longer send to Sample trip: East Asia");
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

  it("swaps in a refreshed token once a week, keeps it encrypted, and a new server token wins", async () => {
    // The API refreshed the server's token when it started (it had no age on record); replies use the refreshed one.
    expect(sent.at(-1)?.token).toBe("refreshed-token-0123456789-abcdef");
    // The graph holds only ciphertext, which opens with the app secret and nothing else.
    const [row] = await h.db.query<{ token: string }>("MATCH (b:InstagramBot {id: 'bot'}) RETURN b.token AS token", {});
    expect(row!.token).not.toContain("refreshed-token");
    expect(openToken(row!.token, APP_SECRET)).toBe("refreshed-token-0123456789-abcdef");
    expect(openToken(row!.token, "another-secret-0123456789")).toBeNull();

    const log = { warn() {}, info() {} };
    let refreshed = 0;
    const api = { ...fakeInstagram, refreshToken: async () => ({ token: `refreshed-${++refreshed}-0123456789-abcdef`, expiresIn: 60 * 24 * 3600 }) };
    const keeper = createTokenKeeper(instagramRepository(h.db), "server-token-0123456789-abcdef", APP_SECRET, api, log);
    // Stored a moment ago: not due.
    await keeper.maybeRefresh();
    expect(refreshed).toBe(0);
    // A week on: due (once a day at most).
    const week = Date.now() + 8 * 24 * 3600_000;
    await keeper.maybeRefresh(week);
    await keeper.maybeRefresh(week + 1000);
    expect(refreshed).toBe(1);
    expect(await keeper.current()).toBe("refreshed-1-0123456789-abcdef");
    // With another app secret the stored token can't be opened: the server's is used, and the logs say why, once.
    const warnings: string[] = [];
    const rekeyed = createTokenKeeper(instagramRepository(h.db), "server-token-0123456789-abcdef", "another-secret-0123456789", api, {
      warn: (_obj, msg) => warnings.push(msg),
      info() {},
    });
    expect(await rekeyed.current()).toBe("server-token-0123456789-abcdef");
    await rekeyed.current();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("app secret");
    // A stored token that has run out (brought back by an old backup, say) is ignored.
    await h.db.query("MATCH (b:InstagramBot {id: 'bot'}) SET b.expiresAt = $past", { past: new Date(Date.now() - 1000).toISOString() });
    expect(await keeper.current()).toBe("server-token-0123456789-abcdef");
    // A different token set on the server is used as it is.
    const other = createTokenKeeper(instagramRepository(h.db), "a-new-server-token-0123456789", APP_SECRET, api, log);
    expect(await other.current()).toBe("a-new-server-token-0123456789");
    // Put the bot's own token back for any test after this one.
    await h.db.query("MATCH (b:InstagramBot {id: 'bot'}) SET b.expiresAt = $later", { later: new Date(Date.now() + 30 * 24 * 3600_000).toISOString() });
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

  it("seals tokens so only the same app secret opens them", () => {
    const sealed = sealToken("a-token-0123456789-abcdef", APP_SECRET);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(openToken(sealed, APP_SECRET)).toBe("a-token-0123456789-abcdef");
    expect(openToken(`${sealed.slice(0, -2)}xx`, APP_SECRET)).toBeNull();
    expect(openToken("plain-token", APP_SECRET)).toBeNull();
  });

  it("follows a photo's redirects only while they stay on Meta's hosts", async () => {
    const hops: string[] = [];
    let released = 0;
    const fetchImpl = (async (url: string | URL) => {
      const at = String(url);
      hops.push(at);
      if (at.includes("lookaside.fbsbx.com")) {
        const body = new ReadableStream({ cancel: () => void released++ });
        return new Response(body, { status: 302, headers: { location: "https://scontent-sea1-1.xx.fbcdn.net/v/receipt.jpg" } });
      }
      if (at.includes("fbcdn.net")) return new Response(Buffer.from("jpeg bytes"), { status: 200 });
      return new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
    }) as typeof fetch;
    const api = createInstagramApi("https://graph.test/v27.0", fetchImpl);
    expect((await api.downloadImage!("https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1")).toString()).toBe("jpeg bytes");
    expect(hops).toEqual(["https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1", "https://scontent-sea1-1.xx.fbcdn.net/v/receipt.jpg"]);
    // The redirect's body was let go of, so its connection is free again.
    expect(released).toBe(1);
    await expect(api.downloadImage!("https://cdninstagram.com/bounce")).rejects.toThrow("Not a Meta media address");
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
