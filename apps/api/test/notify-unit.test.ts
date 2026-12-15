import { describe, expect, it } from "vitest";
import type { StoredPushSubscription } from "../src/repositories/notify";
import type { PushSender } from "../src/services/notify/push";
import { createNotifier, type Notice, type NotifyStore } from "../src/services/notify/service";
import { absoluteUrl, noticeSentId, pushPayload } from "../src/services/notify/text";
import type { Mailer } from "../src/services/reminders/mailer";

/** The notify repository, in memory. */
function memoryStore(users: Record<string, { json?: object; email?: string; devices?: string[] }>) {
  const sent = new Map<string, string>();
  const devices = new Map(Object.entries(users).map(([id, u]) => [id, (u.devices ?? []).map((endpoint): StoredPushSubscription => ({ endpoint, p256dh: "k", auth: "a", createdAt: "" }))]));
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
