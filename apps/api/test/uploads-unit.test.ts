/**
 * The upload checks on their own: what a file is by its bytes, whether the declared type agrees, sizes, a PDF's
 * pages, cleaning a photo before it's kept, and the local file store's signed URLs. No database except the stub.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MB } from "@gadaboo/contracts";
import { afterAll, describe, expect, it } from "vitest";
import type { GraphClient } from "../src/db/graph";
import { AppError } from "../src/errors";
import { checkFile, cleanImage, createFileStore, declaredMatches, pdfPageCount, sniff, UPLOAD_RULES, type GcsUploadsClient } from "../src/services/uploads";
import { compressedPdf, gif, heic, jpeg, m4a, pdf, png, webm, webp } from "./upload-kit";

const rejection = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return { status: e.status, code: e.code, message: e.message };
    throw e;
  }
  throw new Error("expected a rejection");
};

describe("sniffing", () => {
  it("knows each kind by its first bytes", async () => {
    expect(sniff(await jpeg())).toBe("jpeg");
    expect(sniff(png())).toBe("png");
    expect(sniff(webp())).toBe("webp");
    expect(sniff(gif())).toBe("gif");
    expect(sniff(heic())).toBe("heic");
    expect(sniff(pdf(1))).toBe("pdf");
    expect(sniff(webm())).toBe("webm");
    expect(sniff(m4a())).toBe("mp4");
  });

  it("takes a PDF header after a little junk, and nothing it doesn't know", () => {
    expect(sniff(Buffer.concat([Buffer.from("\xEF\xBB\xBF\n"), pdf(1)]))).toBe("pdf");
    expect(sniff(Buffer.from("<html><body>hi</body></html>"))).toBeNull();
    expect(sniff(Buffer.from("MZ\x90\x00 an exe"))).toBeNull();
    expect(sniff(Buffer.alloc(0))).toBeNull();
    // Matroska video is EBML too, but not WebM.
    expect(sniff(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("matroska")]))).toBeNull();
    // AVIF is an ISO box with another codec.
    expect(sniff(Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypavif"), Buffer.alloc(8)]))).toBeNull();
  });

  it("checks the declared type against the bytes, ignoring parameters and empty types", () => {
    expect(declaredMatches("image/jpeg", "jpeg")).toBe(true);
    expect(declaredMatches("audio/webm;codecs=opus", "webm")).toBe(true);
    expect(declaredMatches("IMAGE/HEIF", "heic")).toBe(true);
    expect(declaredMatches("", "heic")).toBe(true);
    expect(declaredMatches("application/octet-stream", "pdf")).toBe(true);
    expect(declaredMatches("image/png", "jpeg")).toBe(false);
    expect(declaredMatches("application/pdf", "jpeg")).toBe(false);
  });
});

describe("PDF pages", () => {
  it("counts page objects, not the page tree", () => {
    expect(pdfPageCount(pdf(1))).toBe(1);
    expect(pdfPageCount(pdf(20))).toBe(20);
  });

  it("finds pages kept in compressed object streams", () => {
    expect(pdfPageCount(compressedPdf(3))).toBe(3);
    expect(pdfPageCount(compressedPdf(25))).toBe(25);
  });

  it("is zero for something that only looks like a PDF", () => {
    expect(pdfPageCount(Buffer.from("%PDF-1.7\nnothing here"))).toBe(0);
  });
});

describe("checking a file against a route's rule", () => {
  const inbox = UPLOAD_RULES.inbox;

  it("accepts what the route takes and says what it is", async () => {
    const photo = checkFile({ filename: "receipt.jpg", declared: "image/jpeg", bytes: await jpeg() }, inbox);
    expect(photo).toMatchObject({ kind: "jpeg", mimeType: "image/jpeg", pages: null, filename: "receipt.jpg" });
    expect(checkFile({ filename: "ticket.pdf", declared: "application/pdf", bytes: pdf(2) }, inbox)).toMatchObject({ kind: "pdf", pages: 2 });
    expect(checkFile({ filename: "IMG_1.HEIC", declared: "", bytes: heic() }, inbox)).toMatchObject({ kind: "heic", mimeType: "image/heic" });
  });

  it("refuses a file whose bytes don't match its type, or a kind the route doesn't take", async () => {
    expect(rejection(() => checkFile({ filename: "x.png", declared: "image/png", bytes: pdf(1) }, inbox))).toMatchObject({ status: 415, code: "file_rejected" });
    const gifRule = rejection(() => checkFile({ filename: "a.gif", declared: "image/gif", bytes: gif() }, inbox));
    expect(gifRule.status).toBe(415);
    expect(gifRule.message).toContain("JPEG, PNG, WebP, HEIC or PDF");
    expect(rejection(() => checkFile({ filename: "page.html", declared: "text/html", bytes: Buffer.from("<html>") }, inbox)).status).toBe(415);
    expect(rejection(() => checkFile({ filename: "empty.jpg", declared: "image/jpeg", bytes: Buffer.alloc(0) }, inbox)).status).toBe(400);
  });

  it("refuses PDFs over 20 pages, and ones with no pages", () => {
    expect(checkFile({ filename: "ok.pdf", declared: "application/pdf", bytes: pdf(20) }, inbox).pages).toBe(20);
    const long = rejection(() => checkFile({ filename: "long.pdf", declared: "application/pdf", bytes: pdf(21) }, inbox));
    expect(long).toMatchObject({ status: 413, message: "long.pdf has 21 pages. PDFs can have up to 20." });
    expect(rejection(() => checkFile({ filename: "hidden.pdf", declared: "application/pdf", bytes: compressedPdf(21) }, inbox)).status).toBe(413);
    expect(rejection(() => checkFile({ filename: "odd.pdf", declared: "application/pdf", bytes: Buffer.from("%PDF-1.4 nothing") }, inbox)).status).toBe(415);
  });

  it("has tighter sizes for some kinds", () => {
    const clip = Buffer.concat([webm(), Buffer.alloc(MB)]);
    const big = rejection(() => checkFile({ filename: "voice.webm", declared: "audio/webm", bytes: clip }, UPLOAD_RULES.assistant));
    expect(big).toMatchObject({ status: 413, message: "voice.webm is too big. Clips can be up to 1 MB." });
    expect(checkFile({ filename: "voice.m4a", declared: "audio/mp4", bytes: m4a() }, UPLOAD_RULES.assistant).kind).toBe("mp4");
    const photo = Buffer.concat([png(), Buffer.alloc(11 * MB)]);
    expect(rejection(() => checkFile({ filename: "big.png", declared: "image/png", bytes: photo }, UPLOAD_RULES.chat)).message).toBe("big.png is too big. Files can be up to 10 MB.");
  });
});

describe("cleaning a photo before it's kept", () => {
  it("drops EXIF, re-encodes as JPEG and keeps it to 2048 px", async () => {
    const { default: sharp } = await import("sharp");
    const original = await jpeg({ width: 3000, height: 1500, exif: true });
    expect((await sharp(original).metadata()).exif).toBeDefined();
    const clean = await cleanImage(original);
    expect(clean).toMatchObject({ mimeType: "image/jpeg", width: 2048, height: 1024 });
    const meta = await sharp(clean.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(clean.bytes.includes(Buffer.from("TestCam"))).toBe(false);
    expect(meta.format).toBe("jpeg");
  });

  it("says so when it can't open a photo", async () => {
    await expect(cleanImage(heic())).rejects.toMatchObject({ status: 415, code: "file_rejected" });
  });
});

describe("the file store", () => {
  /** A graph that keeps Upload nodes in a map, answering the three upload queries. */
  function fakeDb(): GraphClient {
    const rows = new Map<string, Record<string, unknown>>();
    return {
      dialect: "falkordb",
      async query<T>(cypher: string, params: Record<string, unknown> = {}): Promise<T[]> {
        if (cypher.includes("CREATE (f:Upload")) rows.set(params.id as string, { ...params });
        else if (cypher.includes("DELETE f")) rows.delete(params.id as string);
        else if (cypher.includes("MATCH (f:Upload")) return (rows.has(params.id as string) ? [rows.get(params.id as string)] : []) as T[];
        return [];
      },
      ping: async () => true,
      close: async () => undefined,
    };
  }
  const dirs: string[] = [];
  afterAll(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });

  it("keeps files in a local folder and signs short-lived links to them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gadaboo-files-"));
    dirs.push(dir);
    let now = Date.parse("2026-12-15T12:00:00Z");
    const store = createFileStore({ db: fakeDb(), secret: "s".repeat(40), dir, now: () => now })!;
    expect(store.where).toBe("local");
    const file = await store.save({ tripId: "trip/1", by: "u1", bytes: Buffer.from("photo"), contentType: "image/jpeg", ext: "jpg" });
    expect(file.path).toBe(`trips/trip%2F1/${file.id}.jpg`);
    const { url, expiresAt } = await store.signedUrl(file, { apiBase: "https://api.example/" });
    expect(expiresAt).toBe("2026-12-15T12:05:00.000Z");
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(`https://api.example/files/${file.id}/raw`);
    const [exp, sig] = [u.searchParams.get("exp")!, u.searchParams.get("sig")!];
    expect((await store.readSigned(file.id, exp, sig))?.bytes.toString()).toBe("photo");
    expect(await store.readSigned(file.id, exp, `${sig.slice(0, -1)}x`)).toBeNull();
    expect(await store.readSigned(file.id, String(Number(exp) + 60), sig)).toBeNull();
    now += 6 * 60_000;
    expect(await store.readSigned(file.id, exp, sig)).toBeNull();
    await store.remove(file.id);
    expect(await store.find(file.id)).toBeNull();
    // Deleting the trip takes the rest of its files with it.
    const other = await store.save({ tripId: "trip/1", by: "u1", bytes: Buffer.from("photo 2"), contentType: "image/jpeg", ext: "jpg" });
    const kept = await store.save({ tripId: "trip/2", by: "u1", bytes: Buffer.from("other trip"), contentType: "image/jpeg", ext: "jpg" });
    await store.removeTrip("trip/1");
    await expect(stat(join(dir, other.path))).rejects.toThrow();
    expect((await stat(join(dir, kept.path))).isFile()).toBe(true);
  });

  it("uses the bucket's own signed URLs when there is one", async () => {
    const saved: { path: string; contentType: string }[] = [];
    const prefixes: string[] = [];
    const client: GcsUploadsClient = {
      bucket: (name) => ({
        deleteFiles: async (options) => void prefixes.push(`${name}/${options.prefix}`),
        file: (path) => ({
          save: async (_data, options) => void saved.push({ path: `${name}/${path}`, contentType: options.contentType }),
          getSignedUrl: async (options) => [`https://storage.example/${name}/${path}?v=${options.version}&expires=${options.expires}`],
          delete: async () => undefined,
        }),
      }),
    };
    const store = createFileStore({ db: fakeDb(), secret: "s".repeat(40), bucket: { name: "proj-trippr-uploads", client }, now: () => 0 })!;
    const file = await store.save({ tripId: "t1", by: "u1", bytes: Buffer.from("x"), contentType: "image/jpeg", ext: "jpg" });
    expect(saved).toEqual([{ path: `proj-trippr-uploads/trips/t1/${file.id}.jpg`, contentType: "image/jpeg" }]);
    expect((await store.signedUrl(file, { apiBase: "https://api.example" })).url).toBe(`https://storage.example/proj-trippr-uploads/trips/t1/${file.id}.jpg?v=v4&expires=300000`);
    // The API never serves a bucket's files itself.
    expect(await store.readSigned(file.id, "999999999", "x")).toBeNull();
    await store.removeTrip("t1");
    expect(prefixes).toEqual(["proj-trippr-uploads/trips/t1/"]);
  });

  it("is off with neither a bucket nor a folder", () => {
    expect(createFileStore({ db: fakeDb(), secret: "s".repeat(40) })).toBeNull();
  });
});
