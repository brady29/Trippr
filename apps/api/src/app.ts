import { randomBytes, timingSafeEqual } from "node:crypto";
import cors from "@fastify/cors";
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest, type InjectOptions } from "fastify";
import { ZodError, type ZodTypeAny, type z } from "zod";
import { createAuth, type Auth, type AuthUser } from "./auth";
import type { Config } from "./config";
import type { GraphClient } from "./db/graph";
import { AppError, badRequest, forbidden, unauthorized } from "./errors";
import { createRedisBus, LiveHub, type LiveChange } from "./live";
import { createModules, type AppBase, type ModuleOptions } from "./modules";
import { publicRules, RateLimiter } from "./services/rate-limit";
import { createRepositories, type Repositories } from "./repositories";
import { preloadQueries } from "./repositories/queries";
import type { Model } from "./ai";
import { activityRoutes } from "./routes/activities";
import { assistantRoutes } from "./routes/assistant";
import { authRoutes } from "./routes/auth";
import { bookingsRoutes } from "./routes/bookings";
import { calendarRoutes } from "./routes/calendar";
import { climateRoutes } from "./routes/climate";
import { dataRoutes } from "./routes/data";
import { expenseRoutes } from "./routes/expenses";
import { explorerRoutes } from "./routes/explorer";
import { flightRoutes } from "./routes/flights";
import { inboxRoutes } from "./routes/inbox";
import { instagramRoutes } from "./routes/instagram";
import { liveRoutes } from "./routes/live";
import { mediaRoutes } from "./routes/media";
import { metaRoutes } from "./routes/meta";
import { recommendRoutes } from "./routes/recommend";
import { reminderRoutes } from "./routes/reminders";
import { routeRoutes } from "./routes/routes";
import { searchRoutes } from "./routes/search";
import { stayRoutes } from "./routes/stay";
import { telegramRoutes } from "./routes/telegram";
import { todoRoutes } from "./routes/todos";
import { travelRoutes } from "./routes/travel";
import { tripRoutes } from "./routes/trips";
import { cloudSeverity } from "./log-severity";
import type { Assistant } from "./services/assistant/service";
import type { Climate } from "./services/climate/service";
import type { FlightPrices } from "./services/flights/service";
import type { Fx } from "./services/fx/service";
import { createGuards, type Guards } from "./services/guards";
import type { Ideas } from "./services/ideas/service";
import type { InboxReader } from "./services/inbox/reader";
import type { PersonalInbox } from "./services/inbox/personal";
import type { Inbox } from "./services/inbox/service";
import type { Media } from "./services/media/service";
import type { MemberActions } from "./services/members";
import type { Places } from "./services/places/service";
import type { Recommend } from "./services/recommend/service";
import type { Search } from "./services/search/service";
import type { TripSetup } from "./services/setup/service";
import type { TelegramBot } from "./services/telegram/bot";
import type { InstagramBot } from "./services/instagram/bot";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
  interface FastifyContextConfig {
    /** What the read-only demo account sees when it calls this (non-GET) route. */
    demoMessage?: string;
  }
}

export interface AppContext {
  config: Config;
  db: GraphClient;
  repos: Repositories;
  auth: Auth;
  guards: Guards;
  /** Flight price history and booking signal; off unless FLIGHT_PRICES_ENABLED and a provider is configured. */
  flights: FlightPrices;
  /** Exchange rates for expenses (Bank of Canada, else the built-in table). */
  fx: Fx;
  /** Photos and clips for swipe cards (Wikimedia Commons, and clips the group shared). */
  media: Media;
  /** What each month is usually like in a city (Open-Meteo's weather archive, looked up once per city). */
  climate: Climate;
  /** Ideas looked up on Wikidata for cities the catalogue doesn't cover. */
  ideas: Ideas;
  /** Trip setup: plans a new trip from its quiz answers (Gemini on Vertex AI, or rules). */
  setup: TripSetup;
  live: LiveHub;
  /** Tell everyone viewing the trip that `by` just changed something. */
  notify(tripId: string, change: LiveChange, by: string): void;
  /** Reads inbox messages (Gemini when configured, otherwise links only). */
  inboxReader: InboxReader;
  inbox: Inbox;
  /** Each person's own address (username@INBOX_USER_DOMAIN): matches their mail to a trip, or holds it for them to pick. */
  personalInbox: PersonalInbox;
  /** The Model the link lookup asks (Gemini with Search and Maps grounding); null when INBOX_LOOKUP is off or there is no Model. */
  lookupModel: Model | null;
  /** Finds and sets activity pins. */
  places: Places;
  /** Member actions: changes made as a Member through this API's own routes (the inbox and the assistant use it). */
  members: MemberActions;
  /** Semantic search over a trip's activities. */
  search: Search;
  /** "Suggested for this stop". */
  recommend: Recommend;
  /** The trip assistant; off without a Model. */
  assistant: Assistant;
  /** The Telegram bot; null unless TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are set. */
  telegram: TelegramBot | null;
  /** The Instagram bot; null unless INSTAGRAM_ACCESS_TOKEN, INSTAGRAM_APP_SECRET and INSTAGRAM_VERIFY_TOKEN are set. */
  instagram: InstagramBot | null;
  log: FastifyBaseLogger;
  /** Calls this API in-process (for member actions). In-process calls don't count against any rate limit. */
  inject(opts: InjectOptions): Promise<{ statusCode: number; json(): unknown; body: string }>;
  /** The signed-in caller; throws 401 when there is none. */
  user(req: FastifyRequest): AuthUser;
  parse<S extends ZodTypeAny>(schema: S, data: unknown): z.output<S>;
}

export interface BuildOptions extends ModuleOptions {
  config: Config;
  db: GraphClient;
  logger?: boolean | object;
  /** Receives unexpected (500) errors, e.g. to report them to Sentry. */
  onError?: (error: unknown, context: { method: string; route: string }) => void;
  /** Hands the built context to tests, which call modules (member actions, the live hub) directly. */
  expose?: (ctx: AppContext) => void;
}

/** The header that marks a request this process made to itself (ctx.inject). */
const IN_PROCESS_HEADER = "x-gadaboo-in-process";

export async function buildApp({ config, db, logger = true, onError, expose, ...moduleOptions }: BuildOptions): Promise<FastifyInstance> {
  preloadQueries(db.dialect);
  const app = Fastify({
    logger: logger === true ? { level: config.LOG_LEVEL, formatters: { level: cloudSeverity } } : logger,
    // Only the proxies we know about: with `true`, the left-most X-Forwarded-For entry (which the client writes) would
    // become req.ip, and per-address rate limits could be dodged with a made-up header.
    trustProxy: config.TRUST_PROXY_HOPS > 0 ? (_address: string, hop: number) => hop < config.TRUST_PROXY_HOPS : false,
    bodyLimit: 64 * 1024,
  });

  await app.register(cors, {
    origin: config.WEB_ORIGIN.split(",").map((o) => o.trim()),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  });

  // Basic hardening headers on every API answer (the API serves JSON and calendar files, never pages).
  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    reply.header("cross-origin-resource-policy", "cross-origin");
    if (config.NODE_ENV === "production") reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
  });

  // In-process calls carry this key, made fresh for each process and never configured, so no outside request can
  // know it. The rate limits trust it: every in-process call arrives from 127.0.0.1 and would otherwise share one bucket.
  const inProcessKey = Buffer.from(randomBytes(32).toString("base64url"));
  const fromThisProcess = (req: FastifyRequest) => {
    const given = req.headers[IN_PROCESS_HEADER];
    if (typeof given !== "string") return false;
    const bytes = Buffer.from(given);
    return bytes.length === inProcessKey.length && timingSafeEqual(bytes, inProcessKey);
  };

  // Rate limits per address: a general one for everything, and stricter ones for what anyone can call unsigned.
  const perMinute = config.RATE_LIMIT_PER_MINUTE ?? (config.NODE_ENV === "test" ? 0 : 600);
  if (perMinute > 0) {
    const limiter = new RateLimiter();
    const rules = publicRules(config.RATE_LIMIT_PUBLIC_PER_MINUTE);
    app.addHook("onRequest", async (req, reply) => {
      const route = req.routeOptions.url ?? "";
      if (route === "/health" || req.method === "OPTIONS" || fromThisProcess(req)) return;
      const rule = rules.find((r) => r.matches(req.method, route));
      // Calendar feeds are fetched by calendar services from a few shared addresses for all their users, so they
      // are limited per feed (its token) rather than per address, and don't count against the address.
      const key = rule?.keyBy === "path" ? `${rule.name}:${req.url.split("?")[0]}` : `${rule?.name}:${req.ip}`;
      const wait = (rule?.keyBy === "path" ? null : limiter.take(`all:${req.ip}`, perMinute)) ?? (rule ? limiter.take(key, rule.perMinute) : null);
      if (wait !== null) {
        reply.header("retry-after", String(wait));
        throw new AppError(429, "rate_limited", `Too many requests. Try again in ${wait} second${wait === 1 ? "" : "s"}.`);
      }
    });
  }

  const repos = createRepositories(db);
  const auth = createAuth(config);
  const knownUsers = new Map<string, number>();
  const bus = config.LIVE_BUS === "redis" ? await createRedisBus(config.LIVE_REDIS_URL ?? config.FALKORDB_URL, app.log) : null;
  const live = new LiveHub({ bus });
  app.addHook("onClose", async () => {
    live.closeAll();
    await bus?.close();
  });

  // Verify the bearer token (if any) and map it to a User node.
  app.addHook("preHandler", async (req) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) return;
    const user = await auth.verify(header.slice(7));
    const seen = knownUsers.get(user.id);
    if (!seen || Date.now() - seen > 10 * 60_000) {
      await repos.users.upsert(user);
      if (knownUsers.size > 10_000) knownUsers.clear();
      knownUsers.set(user.id, Date.now());
    }
    req.authUser = user;
    // The demo account can look at everything it is invited to and change nothing.
    if (user.isDemo && req.method !== "GET" && req.method !== "HEAD") {
      throw forbidden(req.routeOptions.config.demoMessage ?? "The demo account is read-only");
    }
  });

  const base: AppBase = {
    config,
    db,
    repos,
    auth,
    guards: createGuards(repos),
    live,
    notify(tripId, change, by) {
      live.publish(tripId, change, by);
    },
    log: app.log,
    inject: (opts) => app.inject({ ...opts, headers: { ...opts.headers, [IN_PROCESS_HEADER]: inProcessKey.toString() } }),
    user(req) {
      if (!req.authUser) throw unauthorized();
      return req.authUser;
    },
    parse(schema, data) {
      const result = schema.safeParse(data ?? {});
      if (!result.success) throw badRequest("Invalid request", result.error.flatten());
      return result.data;
    },
  };
  const ctx: AppContext = { ...base, ...createModules(base, moduleOptions) };
  expose?.(ctx);

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.status).send({
        error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) },
      });
    }
    if (error instanceof ZodError) {
      return reply.status(400).send({ error: { code: "bad_request", message: "Invalid request", details: error.flatten() } });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: { code: "bad_request", message: error instanceof Error ? error.message : "Bad request" } });
    }
    req.log.error({ err: error }, "unhandled error");
    onError?.(error, { method: req.method, route: req.routeOptions.url ?? "unknown" });
    return reply.status(500).send({ error: { code: "internal", message: "Something went wrong" } });
  });

  app.setNotFoundHandler((req, reply) =>
    reply.status(404).send({ error: { code: "not_found", message: `No route for ${req.method} ${req.url}` } }),
  );

  await app.register(async (scope) => {
    metaRoutes(scope, ctx);
    dataRoutes(scope, ctx);
    authRoutes(scope, ctx);
    tripRoutes(scope, ctx);
    routeRoutes(scope, ctx);
    activityRoutes(scope, ctx);
    liveRoutes(scope, ctx);
    travelRoutes(scope, ctx);
    bookingsRoutes(scope, ctx);
    expenseRoutes(scope, ctx);
    reminderRoutes(scope, ctx);
    todoRoutes(scope, ctx);
    mediaRoutes(scope, ctx);
    climateRoutes(scope, ctx);
    inboxRoutes(scope, ctx);
    telegramRoutes(scope, ctx);
    instagramRoutes(scope, ctx);
    explorerRoutes(scope, ctx);
    stayRoutes(scope, ctx);
    calendarRoutes(scope, ctx);
    flightRoutes(scope, ctx);
    assistantRoutes(scope, ctx);
    searchRoutes(scope, ctx);
    recommendRoutes(scope, ctx);
  });

  return app;
}
