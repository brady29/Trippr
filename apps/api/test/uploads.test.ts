/**
 * Uploads and the AI budget against the database: photos and PDFs uploaded to the trip inbox (read by a fake
 * reader standing in for Gemini), the checks on what's uploaded, files kept for a trip behind GET /files/:id, and
 * the budget's 429s.
 */
import type { FileUrl, InboxItem, InboxResult } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Extracted, InboxReader, ReaderMessage } from "../src/services/inbox/reader";
import { createFileStore } from "../src/services/uploads";
import { client, signIn, startHarness, type Harness } from "./harness";
import { form, heic, jpeg, pdf, type FormPart } from "./upload-kit";

const TRIP = "asia-2027";
const SECRET = "inbound-secret-0123456789";
const READS = 4;

let next: Extracted = { items: [] };
const read: ReaderMessage[] = [];
const fakeReader: InboxReader = {
  name: "gemini",
  async read(message) {
    read.push(message);
    return next;
  },
};

const idea = (title: string): Extracted["items"][number] => ({
  kind: "activity",
  summary: `${title}, Xi'an`,
  leg: null,
  stay: null,
  expense: null,
  activity: { title, cityCode: "SIA", url: null, tags: ["food"], costCad: null, note: null },
});

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;

/** Members join as editors unless said otherwise. */
async function member(name: string, role: "editor" | "viewer" = "editor") {
  const who = await signIn(h.app, name);
  const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role });
  await who.api.post(`/invites/${invite.body.token}/accept`);
  return who;
}

async function upload(token: string | null, parts: FormPart[], url = `/trips/${TRIP}/inbox/upload`) {
  const { payload, headers } = form(parts);
  const res = await h.app.inject({ method: "POST", url, payload, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  return { status: res.statusCode, body: res.json() as any };
}

beforeAll(async () => {
  h = await startHarness({
    inboxReader: fakeReader,
    env: {
      INBOX_WEBHOOK_SECRET: SECRET,
      INBOX_EMAIL_ADDRESS: "abc123@inbound.postmarkapp.com",
      AI_MEMBER_READS: String(READS),
      // Nothing left in today's budget: members carry on, people who aren't members are paused.
      AI_DAILY_BUDGET_USD: "0",
    },
  });
  owner = await signIn(h.app, "Upload Owner");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  viewer = await member("Upload Viewer", "viewer");
});

afterAll(async () => {
  await h?.close();
});

describe("uploading to the trip inbox", () => {
  it("reads photos and PDFs like an emailed message's attachments", async () => {
    const editor = await member("Upload Editor");
    next = { items: [idea("Muslim Quarter food walk")] };
    read.length = 0;
    const photo = await jpeg();
    const res = await upload(editor.token, [
      { name: "files", filename: "receipt.jpg", type: "image/jpeg", data: photo },
      { name: "files", filename: "ticket.pdf", type: "application/pdf", data: pdf(2) },
      { name: "files", filename: "IMG_0001.HEIC", type: "image/heic", data: heic() },
      { name: "text", value: "From our day in Xi'an" },
    ]);
    expect(res.status).toBe(201);
    expect(res.body as InboxItem[]).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ source: "upload", kind: "activity", status: "applied", subject: "receipt.jpg, ticket.pdf, IMG_0001.HEIC", fromName: "Upload Editor" });

    const message = read.at(-1)!;
    expect(message.text).toBe("From our day in Xi'an");
    expect(message.pdfs).toEqual([{ name: "ticket.pdf", base64: pdf(2).toString("base64") }]);
    expect(message.images).toEqual([
      { name: "receipt.jpg", mediaType: "image/jpeg", base64: photo.toString("base64") },
      { name: "IMG_0001.HEIC", mediaType: "image/heic", base64: heic().toString("base64") },
    ]);
    const inbox = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    expect(inbox.items[0]).toMatchObject({ source: "upload", summary: "Muslim Quarter food walk, Xi'an" });
  });

  it("checks every file by its bytes, its size and its pages", async () => {
    const editor = await member("Upload Checker");
    read.length = 0;
    const lying = await upload(editor.token, [{ name: "files", filename: "photo.png", type: "image/png", data: pdf(1) }]);
    expect(lying).toMatchObject({ status: 415, body: { error: { code: "file_rejected", message: "photo.png isn't what its type says it is." } } });
    const page = await upload(editor.token, [{ name: "files", filename: "page.html", type: "text/html", data: Buffer.from("<html></html>") }]);
    expect(page.status).toBe(415);
    const long = await upload(editor.token, [{ name: "files", filename: "itinerary.pdf", type: "application/pdf", data: pdf(21) }]);
    expect(long).toMatchObject({ status: 413, body: { error: { code: "file_rejected", message: "itinerary.pdf has 21 pages. PDFs can have up to 20." } } });
    const four = await upload(
      editor.token,
      Array.from({ length: 4 }, (_, i) => ({ name: "files", filename: `p${i}.pdf`, type: "application/pdf", data: pdf(1) })),
    );
    expect(four).toMatchObject({ status: 413, body: { error: { message: "Send up to 3 files at a time." } } });
    const big = await upload(editor.token, [{ name: "files", filename: "huge.pdf", type: "application/pdf", data: Buffer.concat([pdf(1), Buffer.alloc(10 * 1024 * 1024 + 1)]) }]);
    expect(big).toMatchObject({ status: 413, body: { error: { message: "That file is too big. Files can be up to 10 MB." } } });
    const none = await upload(editor.token, [{ name: "text", value: "no files" }]);
    expect(none).toMatchObject({ status: 400, body: { error: { message: "Choose a photo or a PDF to upload." } } });
    // None of these reached the reader, or used any of today's reads.
    expect(read).toHaveLength(0);
    next = { items: [] };
    for (let i = 0; i < READS; i++) expect((await upload(editor.token, [{ name: "files", filename: "a.pdf", type: "application/pdf", data: pdf(1) }])).status).toBe(201);
  });

  it("is for everyone on the trip, with multipart only on upload routes", async () => {
    const pdfPart = [{ name: "files", filename: "a.pdf", type: "application/pdf", data: pdf(1) }];
    // A viewer can send files to the trip; what they send waits for an editor.
    next = { items: [] };
    const sent = await upload(viewer.token, pdfPart);
    expect(sent.status).toBe(201);
    expect((sent.body as InboxItem[])[0]).toMatchObject({ status: "pending" });
    expect((await upload(null, pdfPart)).status).toBe(401);
    const demo = (await client(h.app).post("/auth/demo")).body.token as string;
    expect((await upload(demo, pdfPart)).status).toBe(403);
    // Everywhere else a form upload isn't understood, and JSON keeps its 64 KB limit.
    expect((await upload(owner.token, pdfPart, `/trips/${TRIP}/inbox`)).status).toBe(415);
    const tooLong = await owner.api.post(`/trips/${TRIP}/todos`, { title: "x".repeat(70 * 1024) });
    expect(tooLong.status).toBe(413);
    // JSON sent to the upload route is refused with a plain message.
    expect((await owner.api.post(`/trips/${TRIP}/inbox/upload`, { text: "hi" })).status).toBe(415);
  });
});

describe("the AI budget", () => {
  it("answers a 429 the web can show once a member has used today's reads, pasted or uploaded", async () => {
    const editor = await member("Budget Editor");
    next = { items: [idea("Bell Tower at night")] };
    for (let i = 0; i < READS; i++) expect((await editor.api.post(`/trips/${TRIP}/inbox`, { text: `idea ${i}` })).status).toBe(201);
    const pasted = await editor.api.post(`/trips/${TRIP}/inbox`, { text: "one more" });
    expect(pasted.status).toBe(429);
    expect(pasted.body.error).toMatchObject({ code: "ai_limit", details: { kind: "read", limit: READS } });
    expect(pasted.body.error.message).toBe(`Gadaboo has read ${READS} messages and files for you today, which is the daily limit. Try again tomorrow.`);
    expect(Number(pasted.headers["retry-after"])).toBeGreaterThan(0);
    const uploaded = await upload(editor.token, [{ name: "files", filename: "a.pdf", type: "application/pdf", data: pdf(1) }]);
    expect(uploaded).toMatchObject({ status: 429, body: { error: { code: "ai_limit" } } });
    // Someone else still has theirs.
    const other = await member("Budget Other");
    expect((await other.api.post(`/trips/${TRIP}/inbox`, { text: "mine" })).status).toBe(201);
  });

  it("pauses senders who aren't members once the daily budget is spent, and says so on the item", async () => {
    const list = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    const token = list.address!.split("+")[1]!.split("@")[0]!;
    next = { items: [idea("Should not be read")] };
    read.length = 0;
    const res = await client(h.app).post(`/inbound/postmark?secret=${SECRET}`, {
      FromFull: { Email: "stranger@example.com", Name: "Stranger" },
      MailboxHash: token,
      Subject: "A tip",
      TextBody: "Try the dumplings",
    });
    // The webhook still answers 200, so the email service doesn't send it again.
    expect(res.status).toBe(200);
    expect(read).toHaveLength(0);
    const item = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.items[0]!;
    expect(item).toMatchObject({ source: "email", status: "failed", summary: "A tip" });
    expect(item.note).toBe("Couldn't read this: Gadaboo is busy right now. Try again tomorrow.");
  });
});

describe("files kept for a trip", () => {
  it("gives members a short-lived link, and no one else", async () => {
    const store = createFileStore({ db: h.db, secret: h.config.APP_JWT_SECRET, dir: h.config.UPLOADS_DIR ?? `${(await import("node:os")).tmpdir()}/gadaboo-uploads` })!;
    const file = await store.save({ tripId: TRIP, by: owner.id, bytes: Buffer.from("a photo"), contentType: "image/jpeg", ext: "jpg" });

    const res = await viewer.api.get<FileUrl>(`/files/${file.id}`);
    expect(res.status).toBe(200);
    expect(res.body.contentType).toBe("image/jpeg");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const url = new URL(res.body.url);
    expect(url.pathname).toBe(`/files/${file.id}/raw`);
    const raw = await h.app.inject({ method: "GET", url: `${url.pathname}${url.search}` });
    expect(raw.statusCode).toBe(200);
    expect(raw.headers["content-type"]).toBe("image/jpeg");
    expect(raw.body).toBe("a photo");
    const forged = await h.app.inject({ method: "GET", url: `${url.pathname}?exp=${url.searchParams.get("exp")}&sig=${"A".repeat(43)}` });
    expect(forged.statusCode).toBe(403);

    const outsider = await signIn(h.app, "Not On The Trip");
    expect((await outsider.api.get(`/files/${file.id}`)).status).toBe(404);
    expect((await client(h.app).get(`/files/${file.id}`)).status).toBe(401);
    expect((await viewer.api.get(`/files/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });
});
