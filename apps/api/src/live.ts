import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ChangeSetLive, ChatLive } from "@gadaboo/contracts";

/** What a write changed, so open clients refetch only what they need. */
export type LiveChange =
  | { kind: "route"; routeId: string }
  | { kind: "trip" }
  | { kind: "activities" }
  | { kind: "members" }
  | { kind: "inbox" }
  | { kind: "expenses" }
  | { kind: "todos" }
  /** The agent changed a route for someone (or it was undone): pages show who and offer Undo. */
  | ChangeSetLive
  /** A trip chat message was posted or changed (feature 7); it carries the message, so pages add it without asking. */
  | ChatLive
  /** The trip is gone: open pages leave it. */
  | { kind: "deleted" };

export interface LivePresence {
  id: string;
  name: string;
}

interface Client {
  id: string;
  user: LivePresence;
  /** Listens for changes but is not one of the people present (the public demo's visitors). */
  silent: boolean;
  send(event: string, data: unknown): void;
  close(): void;
}

/** One message between API instances. `from` is the sending instance, which ignores its own echoes. */
export type BusMessage =
  | { from: string; type: "change"; tripId: string; change: LiveChange; by: string }
  | { from: string; type: "presence"; tripId: string; people: LivePresence[] };

/**
 * Carries changes and presence between API instances. Without one, the hub
 * only reaches browsers connected to this process, which is right for a
 * single instance. With Redis pub/sub (createRedisBus) any number of
 * instances share it.
 */
export interface LiveBus {
  publish(message: BusMessage): void;
  subscribe(handler: (message: BusMessage) => void): void;
  close(): Promise<void>;
}

export interface LiveHubOptions {
  bus?: LiveBus | null;
  /** How often each instance re-announces who is connected to it (ms). */
  presenceEveryMs?: number;
  /** Another instance's presence is dropped this long after its last announcement (ms). */
  presenceTtlMs?: number;
  now?: () => number;
}

/**
 * Fan-out of trip changes to connected browsers (server-sent events). Each
 * instance holds its own connections; with a bus, every change and every
 * presence list is also sent to the other instances, which pass it on to
 * theirs, so presence shows everyone wherever they are connected.
 */
export class LiveHub {
  readonly instanceId = randomUUID();
  private readonly trips = new Map<string, Set<Client>>();
  /** Presence announced by other instances: trip -> instance -> people. */
  private readonly remote = new Map<string, Map<string, { people: LivePresence[]; at: number }>>();
  private readonly bus: LiveBus | null;
  private readonly ttl: number;
  private readonly now: () => number;
  private readonly timer: ReturnType<typeof setInterval> | null = null;
  /** Changes published while a hold is open, sent once each when it ends. */
  private readonly held = new AsyncLocalStorage<{ open: boolean; changes: Map<string, { tripId: string; change: LiveChange; by: string }> }>();

  constructor(options: LiveHubOptions = {}) {
    this.bus = options.bus ?? null;
    this.ttl = options.presenceTtlMs ?? 60_000;
    this.now = options.now ?? Date.now;
    if (this.bus) {
      this.bus.subscribe((m) => this.receive(m));
      const every = options.presenceEveryMs ?? 20_000;
      this.timer = setInterval(() => this.heartbeat(), every);
      this.timer.unref?.();
    }
  }

  connect(tripId: string, user: LivePresence, sink: { write(chunk: string): void; end(): void }, options: { silent?: boolean } = {}) {
    const silent = options.silent === true;
    const client: Client = {
      id: randomUUID(),
      user,
      silent,
      send: (event, data) => sink.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      close: () => sink.end(),
    };
    const set = this.trips.get(tripId) ?? new Set<Client>();
    set.add(client);
    this.trips.set(tripId, set);
    // A silent listener changes nobody's presence; it still needs the opening event the browser waits for.
    if (silent) client.send("presence", []);
    else this.presenceChanged(tripId);
    return () => {
      set.delete(client);
      if (set.size === 0) this.trips.delete(tripId);
      if (!silent) this.presenceChanged(tripId);
    };
  }

  /** Everyone currently connected to the trip, on any instance, one entry per person. */
  presence(tripId: string): LivePresence[] {
    const seen = new Map<string, LivePresence>();
    for (const p of this.localPeople(tripId)) seen.set(p.id, p);
    const now = this.now();
    for (const [instance, entry] of this.remote.get(tripId) ?? []) {
      if (now - entry.at > this.ttl) {
        this.remote.get(tripId)!.delete(instance);
        continue;
      }
      for (const p of entry.people) if (!seen.has(p.id)) seen.set(p.id, p);
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Runs `work`, holding back every change it publishes (in-process requests included), then sends each distinct
   * change once, whether or not `work` succeeded. A hold inside a hold belongs to the outer one. Changes published
   * after the hold ended (by background work it started) are sent straight away.
   */
  async hold<T>(work: () => Promise<T>): Promise<T> {
    if (this.held.getStore()?.open) return work();
    const batch = { open: true, changes: new Map<string, { tripId: string; change: LiveChange; by: string }>() };
    try {
      return await this.held.run(batch, work);
    } finally {
      batch.open = false;
      for (const { tripId, change, by } of batch.changes.values()) this.publish(tripId, change, by);
    }
  }

  publish(tripId: string, change: LiveChange, by: string) {
    const batch = this.held.getStore();
    if (batch?.open) {
      batch.changes.set(JSON.stringify([tripId, change, by]), { tripId, change, by });
      return;
    }
    this.deliver(tripId, change, by);
    this.bus?.publish({ from: this.instanceId, type: "change", tripId, change, by });
  }

  /** Browsers connected to this instance for the trip. */
  connections(tripId: string) {
    return this.trips.get(tripId)?.size ?? 0;
  }

  closeAll() {
    if (this.timer) clearInterval(this.timer);
    for (const [tripId, set] of this.trips) {
      for (const c of set) c.close();
      this.bus?.publish({ from: this.instanceId, type: "presence", tripId, people: [] });
    }
    this.trips.clear();
  }

  private localPeople(tripId: string): LivePresence[] {
    const seen = new Map<string, LivePresence>();
    for (const c of this.trips.get(tripId) ?? []) if (!c.silent) seen.set(c.user.id, c.user);
    return [...seen.values()];
  }

  private deliver(tripId: string, change: LiveChange, by: string) {
    for (const c of this.trips.get(tripId) ?? []) {
      // The public demo's visitors never get the group's chat.
      if (c.silent && change.kind === "chat") continue;
      c.send("change", { ...change, by });
    }
  }

  private broadcastPresence(tripId: string) {
    const people = this.presence(tripId);
    for (const c of this.trips.get(tripId) ?? []) if (!c.silent) c.send("presence", people);
  }

  private presenceChanged(tripId: string) {
    this.broadcastPresence(tripId);
    this.bus?.publish({ from: this.instanceId, type: "presence", tripId, people: this.localPeople(tripId) });
  }

  private heartbeat() {
    for (const tripId of this.trips.keys()) {
      this.bus?.publish({ from: this.instanceId, type: "presence", tripId, people: this.localPeople(tripId) });
    }
  }

  private receive(message: BusMessage) {
    if (message.from === this.instanceId) return;
    if (message.type === "change") {
      this.deliver(message.tripId, message.change, message.by);
      return;
    }
    const byInstance = this.remote.get(message.tripId) ?? new Map<string, { people: LivePresence[]; at: number }>();
    const before = JSON.stringify(this.presence(message.tripId));
    if (message.people.length) byInstance.set(message.from, { people: message.people, at: this.now() });
    else byInstance.delete(message.from);
    if (byInstance.size) this.remote.set(message.tripId, byInstance);
    else this.remote.delete(message.tripId);
    if (JSON.stringify(this.presence(message.tripId)) !== before) this.broadcastPresence(message.tripId);
  }
}

/** A bus inside one process, for tests: every hub created with the same MemoryBus hears the others. */
export class MemoryBus implements LiveBus {
  private readonly handlers: ((m: BusMessage) => void)[] = [];
  publish(message: BusMessage) {
    for (const h of this.handlers) h(structuredClone(message));
  }
  subscribe(handler: (m: BusMessage) => void) {
    this.handlers.push(handler);
  }
  async close() {
    this.handlers.length = 0;
  }
}

const CHANNEL = "trippr:live";

/**
 * Redis pub/sub between API instances. FalkorDB is a Redis server, so the
 * graph's own URL works. Publishing never throws: while Redis is unreachable
 * each instance still serves its own browsers.
 */
export async function createRedisBus(url: string, log: { warn(obj: unknown, msg?: string): void }): Promise<LiveBus> {
  const { createClient } = await import("redis");
  const pub = createClient({ url });
  const sub = pub.duplicate();
  for (const c of [pub, sub]) c.on("error", (err: unknown) => log.warn({ err: String(err) }, "live bus: redis error"));
  await Promise.all([pub.connect(), sub.connect()]);
  const handlers: ((m: BusMessage) => void)[] = [];
  await sub.subscribe(CHANNEL, (raw: string) => {
    let message: BusMessage;
    try {
      message = JSON.parse(raw) as BusMessage;
    } catch {
      return;
    }
    for (const h of handlers) h(message);
  });
  return {
    publish(message) {
      pub.publish(CHANNEL, JSON.stringify(message)).catch((err: unknown) => log.warn({ err: String(err) }, "live bus: publish failed"));
    },
    subscribe(handler) {
      handlers.push(handler);
    },
    async close() {
      await Promise.allSettled([sub.quit(), pub.quit()]);
    },
  };
}
