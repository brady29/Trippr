import { describe, expect, it } from "vitest";
import type { StoredPushSubscription } from "../src/repositories/notify";
import { fcmOutcome, fcmProjectId, fcmRequest, nativePushFromConfig, nativeTarget, noNativePush, type NativePushSender, type NativePushTarget } from "../src/services/notify/native";
import type { PushSender } from "../src/services/notify/push";
import { createNotifier, type Notice, type NotifyStore } from "../src/services/notify/service";
import { absoluteUrl, noticeSentId, pushPayload } from "../src/services/notify/text";
import type { Mailer } from "../src/services/reminders/mailer";

/** The notify repository, in memory. */
function memoryStore(users: Record<string, { json?: object; email?: string; devices?: string[] }>) {
  const sent = new Map<string, string>();
  const devices = new Map(Object.entries(users).map(([id, u]) => [id, (u.devices ?? []).map((endpoint): StoredPushSubscription => ({ kind: endpoint.startsWith("fcm:") ? "fcm" : endpoint.startsWith("apns:") ? "apns" : "web", endpoint, p256dh: "k", auth: "a", createdAt: "" }))]));
  const store: NotifyStore = {
    settings: async (id) => (users[id] ? { json: users[id]!.json ? JSON.stringify(users[id]!.json) : null, email: users[id]!.email ?? null } : null),
    pushList: async (id) => devices.get(id) ?? [],
    pushDrop: async (endpoint) => {
      for (const [id, list] of devices) devices.set(id, list.filter((d) => d.endpoint !== endpoint));
    },
    telegramChats: async () => [],
    claim: async (id, _user, day) => {
      if (sent.has(id)) return false;
      sent.set(id, day);
      return true;
    },
    release: async (id) => void sent.delete(id),
    prune: async (before) => {
      for (const [id, day] of sent) if (day < before) sent.delete(id);
    },
  };
  return { store, sent, devices };
}

const notice: Notice = { kind: "chat_mention", tripId: "t1", title: "Sam mentioned you", body: "Dinner?", url: "/trips/t1", dedupeKey: "m1" };

describe("dedupe", () => {
  it("gives the same id for the same member, day and key, and a new one the next day", () => {
    expect(noticeSentId("u1", "2027-01-01", "m1")).toBe(noticeSentId("u1", "2027-01-01", "m1"));
    expect(noticeSentId("u1", "2027-01-02", "m1")).not.toBe(noticeSentId("u1", "2027-01-01", "m1"));
    expect(noticeSentId("u2", "2027-01-01", "m1")).not.toBe(noticeSentId("u1", "2027-01-01", "m1"));
    expect(noticeSentId("u1", "2027-01-01", "x".repeat(5000)).length).toBeLessThan(60);
  });

  it("sends once a day, retries after a failure, and prunes old days", async () => {
    let day = "2027-01-01";
    let fail = true;
    const pushed: string[] = [];
    const sender: PushSender = {
      send: async (t) => {
        if (fail) throw new Error("push service down");
        pushed.push(t.endpoint);
        return "sent";
      },
    };
    const { store, sent } = memoryStore({ u1: { devices: ["https://push.test/a"] } });
    const n = createNotifier({ store, push: { sender, publicKey: "pk" }, telegram: null, mailer: null, publicWebUrl: "https://g.test", today: () => day });

    expect((await n.send("u1", notice)).status).toBe("failed");
    expect(sent.size).toBe(0);
    fail = false;
    expect((await n.send("u1", notice)).status).toBe("sent");
    expect((await n.send("u1", notice)).status).toBe("duplicate");
    day = "2027-01-02";
    expect((await n.send("u1", notice)).status).toBe("sent");
    expect(pushed).toHaveLength(2);
    await n.prune("2027-01-02");
    expect([...sent.values()]).toEqual(["2027-01-02"]);
  });
});

describe("channels", () => {
  it("uses only channels set up on the server and chosen for the kind", async () => {
    const mails: string[] = [];
    const mailer: Mailer = { send: async (m) => void mails.push(m.to) };
    const { store } = memoryStore({ u1: { email: "u1@test", json: { chat_mention: ["push", "email"] } }, u2: { email: "u2@test" } });
    const n = createNotifier({ store, push: null, telegram: null, mailer, publicWebUrl: "https://g.test" });
    expect(n.available).toEqual({ push: false, telegram: false, email: true });
    expect(n.publicKey).toBeNull();
    expect((await n.send("u1", notice)).sent).toEqual({ push: 0, telegram: 0, email: 1 });
    // u2 has the defaults: mentions by push only, and push is off here.
    expect((await n.send("u2", notice)).status).toBe("off");
    expect((await n.send("nobody", notice)).status).toBe("off");
    expect(mails).toEqual(["u1@test"]);
  });

  it("drops browsers whose subscription is gone", async () => {
    const sender: PushSender = { send: async (t) => (t.endpoint.endsWith("old") ? "gone" : "sent") };
    const { store, devices } = memoryStore({ u1: { devices: ["https://push.test/old", "https://push.test/new"] } });
    const n = createNotifier({ store, push: { sender, publicKey: "pk" }, telegram: null, mailer: null, publicWebUrl: "https://g.test" });
    const res = await n.send("u1", notice);
    expect(res).toMatchObject({ status: "sent", expired: 1, sent: { push: 1 } });
    expect(devices.get("u1")!.map((d) => d.endpoint)).toEqual(["https://push.test/new"]);
  });

  it("keeps push messages small and links absolute where they leave the app", () => {
    const payload = JSON.parse(pushPayload({ ...notice, body: "x".repeat(2000) }));
    expect(payload.body.length).toBe(400);
    expect(payload).toMatchObject({ kind: "chat_mention", url: "/trips/t1", tag: "m1" });
    expect(absoluteUrl("/trips/t1", "https://gadaboo.ca/")).toBe("https://gadaboo.ca/trips/t1");
    expect(absoluteUrl("https://other.test/x", "https://gadaboo.ca")).toBe("https://other.test/x");
  });
});

describe("native app push (feature 8)", () => {
  const token = "fJ3k9_x:APA91bH-abcdefghijklmnopqrstuvwxyz0123456789";

  it("leaves native tokens out while the native sender is the no-op one", async () => {
    const pushed: string[] = [];
    const sender: PushSender = { send: async (t) => (pushed.push(t.endpoint), "sent") };
    const { store } = memoryStore({ u1: { devices: [`fcm:${token}`, "https://push.test/a"] } });
    const n = createNotifier({ store, push: { sender, publicKey: "pk" }, native: noNativePush, telegram: null, mailer: null, publicWebUrl: "https://g.test" });
    const result = await n.send("u1", notice);
    expect(result.status).toBe("sent");
    expect(result.sent.push).toBe(1);
    expect(pushed).toEqual(["https://push.test/a"]);
  });

  it("is off with only native tokens and no native sender", async () => {
    const { store } = memoryStore({ u1: { devices: [`fcm:${token}`] } });
    const n = createNotifier({ store, push: null, telegram: null, mailer: null, publicWebUrl: "https://g.test" });
    expect(n.available.push).toBe(false);
    expect((await n.send("u1", notice)).status).toBe("off");
  });

  it("sends to the kinds a native sender reaches, with the push payload, and forgets gone tokens", async () => {
    const calls: { target: NativePushTarget; title: string; url: string }[] = [];
    const native: NativePushSender = {
      enabled: true,
      kinds: ["fcm"],
      send: async (target, payload) => {
        calls.push({ target, title: payload.title, url: payload.url });
        return target.token.endsWith("gone") ? "gone" : "sent";
      },
    };
    const { store, devices } = memoryStore({ u1: { devices: [`fcm:${token}`, `fcm:${token}gone`, `apns:${"a".repeat(64)}`] } });
    const n = createNotifier({ store, push: null, native, telegram: null, mailer: null, publicWebUrl: "https://g.test" });
    expect(n.available.push).toBe(true);
    const result = await n.send("u1", notice);
    expect(result).toMatchObject({ status: "sent", expired: 1 });
    expect(result.sent.push).toBe(1);
    expect(calls.map((c) => c.target.kind)).toEqual(["fcm", "fcm"]);
    expect(calls[0]).toMatchObject({ title: "Sam mentioned you", url: "/trips/t1" });
    expect(devices.get("u1")!.map((d) => d.endpoint)).toEqual([`fcm:${token}`, `apns:${"a".repeat(64)}`]);
  });

  it("reads stored endpoints back into native targets", () => {
    expect(nativeTarget(`fcm:${token}`)).toEqual({ kind: "fcm", token });
    expect(nativeTarget("apns:abc")).toEqual({ kind: "apns", token: "abc" });
    expect(nativeTarget("https://push.test/a")).toBeNull();
  });
});

describe("the FCM HTTP v1 request", () => {
  const payload = JSON.parse(pushPayload({ ...notice, dedupeKey: "mention:m1" }));

  it("builds the send call for one device", () => {
    const req = fcmRequest({ projectId: "gadaboo-app", accessToken: "ya29.token", token: "tok-123", payload, ttlSeconds: 86_400, now: Date.UTC(2027, 0, 1) });
    expect(req.url).toBe("https://fcm.googleapis.com/v1/projects/gadaboo-app/messages:send");
    expect(req.method).toBe("POST");
    expect(req.headers.authorization).toBe("Bearer ya29.token");
    const { message } = JSON.parse(req.body);
    expect(message.token).toBe("tok-123");
    expect(message.notification).toEqual({ title: "Sam mentioned you", body: "Dinner?" });
    expect(message.data).toEqual({ kind: "chat_mention", url: "/trips/t1", tag: "mention:m1", tripId: "t1" });
    for (const v of Object.values(message.data)) expect(typeof v).toBe("string");
    expect(message.android).toMatchObject({ ttl: "86400s", collapse_key: "mention:m1" });
    expect(message.apns.headers).toMatchObject({ "apns-expiration": String(Date.UTC(2027, 0, 1) / 1000 + 86_400), "apns-collapse-id": "mention:m1" });
    expect(message.apns.payload.aps["thread-id"]).toBe("t1");
  });

  it("leaves out the trip when there is none, keeps collapse ids to 64 bytes, and refuses a bad project id", () => {
    const long = { ...payload, tripId: null, tag: "x".repeat(100) };
    const { message } = JSON.parse(fcmRequest({ projectId: "p-1234", accessToken: "t", token: "tok", payload: long, ttlSeconds: 60 }).body);
    expect(message.data.tripId).toBeUndefined();
    expect(message.apns.payload.aps["thread-id"]).toBeUndefined();
    expect(Buffer.byteLength(message.apns.headers["apns-collapse-id"])).toBeLessThanOrEqual(64);
    expect(() => fcmRequest({ projectId: "../evil", accessToken: "t", token: "tok", payload, ttlSeconds: 60 })).toThrow();
  });

  it("reads FCM's answers", () => {
    expect(fcmOutcome(200, { name: "projects/p/messages/1" })).toBe("sent");
    expect(fcmOutcome(404, { error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } })).toBe("gone");
    expect(fcmOutcome(400, { error: { status: "INVALID_ARGUMENT", details: [{ errorCode: "UNREGISTERED" }] } })).toBe("gone");
    expect(fcmOutcome(400, { error: { status: "INVALID_ARGUMENT" } })).toBe("retry");
    expect(fcmOutcome(429, null)).toBe("retry");
    expect(fcmOutcome(503, null)).toBe("retry");
  });

  it("reads the project from the service account key, and stays a no-op sender until sending is wired", () => {
    expect(fcmProjectId(JSON.stringify({ project_id: "gadaboo-app", client_email: "x@y", private_key: "k" }))).toBe("gadaboo-app");
    expect(fcmProjectId("nope")).toBeNull();
    expect(fcmProjectId(undefined)).toBeNull();
    expect(nativePushFromConfig({ FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: "p" }) }).enabled).toBe(false);
  });
});
