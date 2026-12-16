import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRedisBus, LiveHub, MemoryBus, type LivePresence } from "../src/live";
import { publicRules, RateLimiter } from "../src/services/rate-limit";
import { telegramChunks } from "../src/services/reminders/service";
import { client, startHarness, type Harness } from "./harness";

function sink() {
  const events: { event: string; data: unknown }[] = [];
  return {
    events,
    write(chunk: string) {
      const m = /^event: (\w+)\ndata: (.*)\n\n$/s.exec(chunk);
      if (m) events.push({ event: m[1]!, data: JSON.parse(m[2]!) });
    },
    end() {},
    last(event: string) {
      return [...events].reverse().find((e) => e.event === event)?.data;
    },
  };
}

const ana: LivePresence = { id: "u-ana", name: "Ana" };
const ben: LivePresence = { id: "u-ben", name: "Ben" };

describe("rate limiter", () => {
  it("allows a burst, then refills evenly over the minute", () => {
    let now = 0;
    const limiter = new RateLimiter(() => now);
    for (let i = 0; i < 3; i++) expect(limiter.take("ip", 3)).toBeNull();
    expect(limiter.take("ip", 3)).toBe(20);
    now += 20_000;
    expect(limiter.take("ip", 3)).toBeNull();
    expect(limiter.take("other", 3)).toBeNull();
  });

  it("puts sign-in, invites, calendar feeds and webhooks under stricter rules", () => {
    const rules = publicRules(10);
    const find = (m: string, r: string) => rules.find((x) => x.matches(m, r))?.name ?? null;
    expect(find("POST", "/auth/dev-login")).toBe("sign-in");
    expect(find("GET", "/auth/config")).toBeNull();
    expect(find("POST", "/invites/:token/accept")).toBe("invite");
    expect(find("GET", "/cal/:file")).toBe("calendar");
    expect(find("POST", "/inbound/postmark")).toBe("webhook");
    expect(find("GET", "/shares/:slug")).toBe("share");
    expect(find("GET", "/shares/popular")).toBe("share");
    expect(find("POST", "/shares/:slug/copy")).toBe("share-copy");
    expect(find("POST", "/routes/:id/share")).toBeNull();
    expect(find("GET", "/trips/:id")).toBeNull();
  });
});

describe("telegram chunks", () => {
  it("splits a long digest at line breaks under Telegram's limit", () => {
    const text = Array.from({ length: 300 }, (_, i) => `• Reminder number ${i} with some words`).join("\n");
    const parts = telegramChunks(text);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 4000)).toBe(true);
    expect(parts.join("\n")).toBe(text);
    expect(telegramChunks("short")).toEqual(["short"]);
  });
});

describe("live hub across instances", () => {
  it("passes changes and presence to the other instances", () => {
    const bus = new MemoryBus();
    const a = new LiveHub({ bus });
    const b = new LiveHub({ bus });
    const onA = sink();
    const onB = sink();
    const leaveA = a.connect("t1", ana, onA);
    b.connect("t1", ben, onB);

    expect(a.presence("t1").map((p) => p.name)).toEqual(["Ana", "Ben"]);
    expect(onA.last("presence")).toEqual([ana, ben]);
    expect(onB.last("presence")).toEqual([ana, ben]);

    a.publish("t1", { kind: "trip" }, ana.id);
    expect(onB.last("change")).toEqual({ kind: "trip", by: ana.id });
    // Each instance delivers once: no echo back to the sender's own browsers.
    expect(onA.events.filter((e) => e.event === "change")).toHaveLength(1);

    leaveA();
    expect(onB.last("presence")).toEqual([ben]);
    a.closeAll();
    b.closeAll();
  });

  it("forgets an instance that stopped announcing itself", () => {
    let now = 0;
    const bus = new MemoryBus();
    const a = new LiveHub({ bus, now: () => now, presenceTtlMs: 1000 });
    const b = new LiveHub({ bus, now: () => now, presenceTtlMs: 1000 });
    a.connect("t1", ana, sink());
    expect(b.presence("t1")).toEqual([ana]);
    now += 1500;
    expect(b.presence("t1")).toEqual([]);
    a.closeAll();
    b.closeAll();
  });

  it("works over Redis pub/sub", async () => {
    if ((process.env.DB_DIALECT ?? "falkordb") !== "falkordb") return;
    const url = process.env.FALKORDB_URL ?? "redis://localhost:6379";
    const log = { warn: () => {} };
    const [busA, busB] = await Promise.all([createRedisBus(url, log), createRedisBus(url, log)]);
    const a = new LiveHub({ bus: busA });
    const b = new LiveHub({ bus: busB });
    const tripId = `t-${Math.random().toString(36).slice(2)}`;
    const onB = sink();
    b.connect(tripId, ben, onB);
    a.connect(tripId, ana, sink());
    a.publish(tripId, { kind: "activities" }, ana.id);
    const deadline = Date.now() + 3000;
    while (!onB.last("change") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(onB.last("change")).toEqual({ kind: "activities", by: ana.id });
    expect(b.presence(tripId).map((p) => p.name)).toEqual(["Ana", "Ben"]);
    a.closeAll();
    b.closeAll();
    await Promise.all([busA.close(), busB.close()]);
  });
});

describe("API hardening", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ env: { RATE_LIMIT_PER_MINUTE: "40", RATE_LIMIT_PUBLIC_PER_MINUTE: "3" } });
  });
  afterAll(async () => h?.close());

  it("sends hardening headers", async () => {
    const res = await client(h.app).get("/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("limits invite guessing per address and says when to try again", async () => {
    const anon = client(h.app);
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await anon.get(`/invites/nope-${i}`)).status);
    expect(codes.slice(0, 3).every((c) => c !== 429)).toBe(true);
    const res = await anon.get("/invites/nope-x");
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("rate_limited");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    // Health checks are never limited.
    expect((await anon.get("/health")).status).toBe(200);
  });

  it("ignores a made-up X-Forwarded-For: the address is the one the trusted proxy added", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await h.app.inject({ method: "GET", url: `/invites/spoof-${i}`, headers: { "x-forwarded-for": `10.0.0.${i}, 203.0.113.9` } });
      codes.push(res.statusCode);
    }
    // All six come from 203.0.113.9 (the right-most entry), so the invite limit of 3 applies to them together.
    expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(3);
  });

  it("limits calendar feeds per feed, not per address", async () => {
    const hit = (file: string) => h.app.inject({ method: "GET", url: `/cal/${file}`, headers: { "x-forwarded-for": "198.51.100.7" } });
    const feed = `${"a".repeat(43)}.ics`;
    for (let i = 0; i < 9; i++) await hit(feed);
    expect((await hit(feed)).statusCode).toBe(429);
    // Another feed fetched from the same (shared) address is unaffected.
    expect((await hit(`${"b".repeat(43)}.ics`)).statusCode).not.toBe(429);
  });

  it("limits everything else at the general rate", async () => {
    const anon = client(h.app);
    let limited = false;
    for (let i = 0; i < 50 && !limited; i++) limited = (await anon.get("/auth/config")).status === 429;
    expect(limited).toBe(true);
  });
});
