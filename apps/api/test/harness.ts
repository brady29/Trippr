import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FastifyInstance, InjectOptions } from "fastify";
import { buildApp, type AppContext } from "../src/app";
import type { Geocoder } from "../src/services/places/geocoder";
import type { InboxReader } from "../src/services/inbox/reader";
import type { ModelAdapter } from "../src/ai";
import type { FetchName } from "../src/modules";
import { loadConfig, type Config } from "../src/config";
import { applySchema, createGraphClient, type AdminGraphClient } from "../src/db";
import { migrateGraphExplorer, type ExplorerMigrationResult } from "../src/db/explorer-migration";
import { seedDatabase, type SeedResult } from "../src/db/seed";
import type { FlightPricesOptions } from "../src/services/flights/service";
import type { QueryEmbedder } from "../src/services/search/embedder";
import type { TelegramApi } from "../src/services/telegram/api";
import type { PushSender } from "../src/services/notify/push";
import type { Mailer } from "../src/services/reminders/mailer";
import type { GuideOrderer } from "../src/services/guides/write-up";
import type { PersonaWriter } from "../src/services/taste/persona";
import type { CameraModel } from "../src/services/camera/model";
import type { NativePushSender } from "../src/services/notify/native";
import type { SeedReader } from "../src/services/seed/reader";
import type { InstagramApi } from "../src/services/instagram/api";

const ROOT = resolve(import.meta.dirname, "../../..");
export const SEED_DIR = resolve(ROOT, "seed");

export interface Harness {
  app: FastifyInstance;
  /** Member actions, called directly (as the inbox and the assistant do). */
  members: AppContext["members"];
  /** The live hub, to listen for the changes a write publishes. */
  live: AppContext["live"];
  db: AdminGraphClient;
  config: Config;
  seed: SeedResult;
  explorer: ExplorerMigrationResult;
  ownerInvite: string;
  close(): Promise<void>;
}

/**
 * A throwaway database for each test run: a uniquely named FalkorDB graph
 * (or the Neo4j database when DB_DIALECT=neo4j), migrated and seeded with
 * the made-up sample trip, then deleted afterwards.
 */
export async function startHarness(
  options: {
    env?: Record<string, string>;
    /** A fake inbox reader; without one the inbox asks the Model when `modelAdapter` is given, and reads links only otherwise. */
    inboxReader?: InboxReader;
    /**
     * The provider behind the Model (a scripted adapter, see src/ai/scripted.ts): the trip assistant answers with it,
     * trip setup plans with it, the inbox reads with it (unless `inboxReader` is given), and the link lookup asks it
     * when the test sets INBOX_LOOKUP=on. Without one there is no Model: no assistant, the rules planner, the basic
     * reader and no lookup.
     */
    modelAdapter?: ModelAdapter;
    geocoder?: Geocoder;
    /** Flight price provider and clock; the feature itself is on only with FLIGHT_PRICES_ENABLED in env. */
    flightPrices?: Pick<FlightPricesOptions, "provider" | "today">;
    /** The search query embedder; none unless a test passes one (a test run never reads CLOUDFLARE_* from the environment). */
    queryEmbedder?: QueryEmbedder | null;
    /** A fake Telegram Bot API; the bot is on only when the test also sets TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET. */
    telegramApi?: TelegramApi;
    /** A fake Instagram Graph API; the bot is on only when the test also sets the INSTAGRAM_* token, secret and verify token. */
    instagramApi?: InstagramApi;
    /**
     * Fake fetches for outside services (exchange rates, card photos, the weather archive, Wikidata ideas, inbox link
     * previews, short Google Maps links). A fake turns its service on; without one it is off and nothing is fetched.
     */
    fetches?: Partial<Record<FetchName, typeof fetch>>;
    /** Load seed/world/ too (about 11,000 cities); off by default to keep test graphs small. */
    world?: boolean;
    /** A fake web push sender; push is on only when the test also sets VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY. */
    pushSender?: PushSender;
    /** A fake mailer for notices; email is on only with one (or POSTMARK_SERVER_TOKEN and REMINDERS_FROM_EMAIL). */
    mailer?: Mailer;
    /** Orders "Write it up" drafts (a fake); without one they're listed as planned. */
    guideOrderer?: GuideOrderer;
    /** A fake fetch for the nearby rain forecast; used only when the test also sets NEARBY_WEATHER=on. */
    weatherFetch?: typeof fetch;
    /** A fake fetch for Cloudflare Turnstile; checked only when the test also sets TURNSTILE_SECRET. */
    turnstileFetch?: typeof fetch;
    /** A fake persona writer for the taste quiz; without one, the plain line is used. */
    personaWriter?: PersonaWriter;
    /** The camera's model (a fake); without one the camera answers 503, as it does without Gemini. */
    cameraModel?: CameraModel;
    /** A fake sender for the native app's device tokens; without one, native tokens are kept but nothing is sent. */
    nativePushSender?: NativePushSender;
    /** A fake seed reader for starting a trip from a link or a screenshot; without one, the basic reader (cities named in text). */
    seedReader?: SeedReader;
    /** A fake mailer for the inbox's replies to personal-address emails; without one none are sent. */
    inboxMailer?: Mailer;
  } = {},
): Promise<Harness> {
  const graph = `gadaboo_test_${randomBytes(4).toString("hex")}`;
  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    FALKORDB_GRAPH: graph,
    APP_JWT_SECRET: "test-secret-test-secret-test-secret-123",
    AUTH_DEV_LOGIN: "true",
    DEMO_TRIP_ID: "demo-trip",
    LOG_LEVEL: "warn",
    GEOCODER: "none",
    GEMINI_API_KEY: "",
    SEARCH_EMBEDDER: "off",
    CLOUDFLARE_ACCOUNT_ID: "",
    CLOUDFLARE_API_TOKEN: "",
    INBOX_LOOKUP: "off",
    VERTEX_PROJECT_ID: "",
    GOOGLE_CLOUD_PROJECT: "",
    PLANNER_PROVIDER: options.modelAdapter ? "gemini" : "rules",
    INSTAGRAM_ACCESS_TOKEN: "",
    PICKS: "off",
    ...options.env,
  });
  const db = await createGraphClient(config);
  if (db.dialect === "neo4j") await db.dropAll();
  await applySchema(db, readFileSync(resolve(ROOT, `db/schema/${db.dialect}.cypher`), "utf8"));
  const ownerInvite = `owner-${randomBytes(8).toString("hex")}`;
  const seed = await seedDatabase(db, { seedDir: resolve(ROOT, "seed"), ownerInviteToken: ownerInvite, world: options.world ?? false });
  const explorer = await migrateGraphExplorer(db, { seedDir: SEED_DIR });
  let ctx: AppContext | undefined;
  const app = await buildApp({
    config,
    db,
    logger: false,
    expose: (built) => {
      ctx = built;
    },
    ...(options.inboxReader ? { inboxReader: options.inboxReader } : {}),
    ...(options.geocoder ? { geocoder: options.geocoder } : {}),
    ...(options.flightPrices ? { flightPrices: options.flightPrices } : {}),
    ...(options.queryEmbedder !== undefined ? { queryEmbedder: options.queryEmbedder } : {}),
    ...(options.telegramApi ? { telegramApi: options.telegramApi } : {}),
    ...(options.pushSender ? { pushSender: options.pushSender } : {}),
    ...(options.mailer ? { mailer: options.mailer } : {}),
    guideOrderer: options.guideOrderer ?? null,
    ...(options.weatherFetch ? { weatherFetch: options.weatherFetch } : {}),
    ...(options.turnstileFetch ? { turnstileFetch: options.turnstileFetch } : {}),
    personaWriter: options.personaWriter ?? null,
    cameraModel: options.cameraModel ?? null,
    ...(options.nativePushSender ? { nativePushSender: options.nativePushSender } : {}),
    ...(options.seedReader ? { seedReader: options.seedReader } : {}),
    ...(options.instagramApi ? { instagramApi: options.instagramApi } : {}),
    ...(options.fetches ? { fetches: options.fetches } : {}),
    inboxMailer: options.inboxMailer ?? null,
    modelAdapter: options.modelAdapter ?? null,
  });
  return {
    app,
    members: ctx!.members,
    live: ctx!.live,
    db,
    config,
    seed,
    explorer,
    ownerInvite,
    async close() {
      await app.close();
      await db.dropAll();
      await db.close();
    },
  };
}

/**
 * Another API instance on the harness's graph (as with API_MAX_INSTANCES > 1): its own app and database client, the
 * same data, and the same settings unless `config` changes some. Closing it leaves the graph for the harness to drop.
 * Use this, not a second startHarness, for other settings mid-file: on Neo4j every harness shares the one database and
 * drops it when it starts and when it closes.
 */
export async function startInstance(
  h: Harness,
  options: { modelAdapter?: ModelAdapter; config?: Partial<Config> } = {},
): Promise<{ app: FastifyInstance; close(): Promise<void> }> {
  const config = { ...h.config, ...options.config };
  const db = await createGraphClient(config);
  const app = await buildApp({ config, db, logger: false, modelAdapter: options.modelAdapter ?? null });
  return {
    app,
    async close() {
      await app.close();
      await db.close();
    },
  };
}

export type Response<T = any> = { status: number; body: T; headers: Record<string, unknown>; text: string };

/** A tiny client bound to one signed-in user. */
export function client(app: FastifyInstance, token?: string) {
  const call = async <T = any>(method: InjectOptions["method"], url: string, payload?: unknown): Promise<Response<T>> => {
    const res = await app.inject({
      method,
      url,
      ...(payload !== undefined ? { payload: payload as object } : {}),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    let body: any = undefined;
    try {
      body = res.json();
    } catch {
      body = undefined;
    }
    return { status: res.statusCode, body, headers: res.headers, text: res.body };
  };
  return {
    get: <T = any>(url: string) => call<T>("GET", url),
    post: <T = any>(url: string, body?: unknown) => call<T>("POST", url, body ?? {}),
    put: <T = any>(url: string, body?: unknown) => call<T>("PUT", url, body ?? {}),
    patch: <T = any>(url: string, body?: unknown) => call<T>("PATCH", url, body ?? {}),
    del: <T = any>(url: string) => call<T>("DELETE", url),
  };
}

export async function signIn(app: FastifyInstance, name: string) {
  const res = await client(app).post<{ token: string; user: { id: string } }>("/auth/dev-login", { name });
  if (res.status !== 200) throw new Error(`dev-login failed: ${res.status} ${res.text}`);
  return { token: res.body.token, id: res.body.user.id, api: client(app, res.body.token) };
}
