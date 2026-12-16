import { join } from "node:path";
import { fileURLToPath } from "node:url";
import cors from "@fastify/cors";
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest, type InjectOptions } from "fastify";
import { ZodError, type ZodTypeAny, type z } from "zod";
import { createAuth, type Auth, type AuthUser } from "./auth";
import type { Config } from "./config";
import type { GraphClient } from "./db/graph";
import { AppError, badRequest, forbidden, unauthorized } from "./errors";
import { createRedisBus, LiveHub, type LiveBus, type LiveChange } from "./live";
import { publicRules, RateLimiter } from "./services/rate-limit";
import { createRepositories, type Repositories } from "./repositories";
import { preloadQueries } from "./repositories/queries";
import { activityRoutes } from "./routes/activities";
import { assistantRoutes } from "./routes/assistant";
import { chatRoutes } from "./routes/chat";
import { authRoutes } from "./routes/auth";
import { dataRoutes } from "./routes/data";
import { expenseRoutes } from "./routes/expenses";
import { explorerRoutes } from "./routes/explorer";
import { flightRoutes } from "./routes/flights";
import { watchRoutes } from "./routes/watches";
import { goRoutes } from "./routes/go";
import { bookingCheckoutRoutes } from "./routes/booking-checkout";
import { liveRoutes } from "./routes/live";
import { travelRoutes } from "./routes/travel";
import { bookingsRoutes } from "./routes/bookings";
import { calendarRoutes } from "./routes/calendar";
import { changeSetRoutes } from "./routes/changesets";
import { inboxRoutes } from "./routes/inbox";
import { telegramRoutes } from "./routes/telegram";
import { todoRoutes } from "./routes/todos";
import { createTelegramApi, type TelegramApi } from "./services/telegram/api";
import { createTelegramBot } from "./services/telegram/bot";
import type { AssistantModel } from "./services/assistant/model";
import type { QueryEmbedder } from "./services/search/embedder";
import { createInbox, type Inbox } from "./services/inbox/service";
import { createChat, type Chat } from "./services/chat/service";
import { createNominatim, noGeocoder, type Geocoder } from "./services/places/geocoder";
import { createPlaces, type Places } from "./services/places/service";
import { basicReader, createGeminiReader, type InboxReader } from "./services/inbox/reader";
import { createGeminiLookup, type PlaceLookup } from "./services/inbox/lookup";
import { createGemini, type Gemini } from "./services/gemini/client";
import { cloudSeverity } from "./log-severity";
import { metaRoutes } from "./routes/meta";
import { routeRoutes } from "./routes/routes";
import { climateRoutes } from "./routes/climate";
import { mediaRoutes } from "./routes/media";
import { recommendRoutes } from "./routes/recommend";
import { reminderRoutes } from "./routes/reminders";
import { searchRoutes } from "./routes/search";
import { stayRoutes } from "./routes/stay";
import { tripRoutes } from "./routes/trips";
import { createGuards, type Guards } from "./services/guards";
import { createFlightPrices, type FlightPrices, type FlightPricesOptions } from "./services/flights/service";
import { createFx, type Fx } from "./services/fx/service";
import { createIdeas, type Ideas } from "./services/ideas/service";
import { createGeminiPlanner, createGeminiPlannerModel, type PlannerModel, type PlannerModelOptions } from "./services/setup/gemini-planner";
import { createRulesPlanner } from "./services/setup/rules-planner";
import { createTripSetup, type TripSetup } from "./services/setup/service";
import { loadKnownAreas } from "./services/setup/tools";
import type { Planner } from "./services/setup/types";
import { createClimate, type Climate } from "./services/climate/service";
import { createOpenverse } from "./services/media/openverse";
import { createMedia, type Media } from "./services/media/service";
import { notifyRoutes } from "./routes/notify";
import { notifierFromConfig, type Notifier } from "./services/notify/service";
import type { PushSender } from "./services/notify/push";
import type { Mailer } from "./services/reminders/mailer";
import { AiLimitError, openAiBudget, type AiBudget } from "./services/ai-budget";
import { openFileStore, type FileStore } from "./services/uploads";
import { fileRoutes } from "./routes/files";
import { guideRoutes } from "./routes/guides";
import { createGeminiOrderer, type GuideOrderer } from "./services/guides/write-up";
import { mapRoutes } from "./routes/map";
import { shareRoutes } from "./routes/shares";
import { nearbyRoutes } from "./routes/nearby";
import { withRedactedRequests } from "./log-redact";
import { tasteRoutes } from "./routes/taste";
import { guestMayCall, signUpNeeded } from "./services/guests/access";
import { createGeminiPersonaWriter, type PersonaWriter } from "./services/taste/persona";
import { createTasteService, type TasteService } from "./services/taste/service";
import { groupTasteSection } from "./services/taste/prompt";
import { cameraRoutes } from "./routes/camera";
import { createGeminiCameraModel, type CameraModel } from "./services/camera/model";
import type { NativePushSender } from "./services/notify/native";
import { seedRoutes } from "./routes/seed";
import { basicSeedReader, createGeminiSeedReader, type SeedReader } from "./services/seed/reader";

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
  /** Gemini on Vertex AI (or the Gemini Developer API in development); null when it isn't set up. */
  gemini: Gemini | null;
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
  /** The AI budget: per-person daily allowances, Gadaboo's daily spend, and a log line per Gemini call. */
  ai: AiBudget;
  /** Each person's taste quiz (spec feature 6): their answers, persona line, and what the recommender reads. */
  taste: TasteService;
  /** Files kept for trips (the uploads bucket, or a local folder outside production); null when there's nowhere. */
  files: FileStore | null;
  live: LiveHub;
  /** Tell everyone viewing the trip that `by` just changed something. */
  notify(tripId: string, change: LiveChange, by: string): void;
  /** Send one member a notice by web push, Telegram or email, as their notification settings say (services/notify). */
  notices: Notifier;
  /** Reads inbox messages (Gemini when configured, otherwise links only). */
  inboxReader: InboxReader;
  inbox: Inbox;
  /** Reads a link, text or file a new trip starts from (feature 5): Gemini when configured, otherwise cities named in text. */
  seedReader: SeedReader;
  /** Trip chat (feature 7); its routes answer 404 unless CHAT=on. */
  chat: Chat;
  /** Finds the place behind an inbox link (Gemini with Search and Maps grounding); null when INBOX_LOOKUP is off or Gemini isn't set up. */
  placeLookup: PlaceLookup | null;
  /** Finds and sets activity pins. */
  places: Places;
  log: FastifyBaseLogger;
  /** Calls this API in-process, e.g. to apply an inbox item as the person who sent it. */
  inject(opts: InjectOptions): Promise<{ statusCode: number; json(): unknown; body: string }>;
  /** The signed-in caller; throws 401 when there is none. */
  user(req: FastifyRequest): AuthUser;
  parse<S extends ZodTypeAny>(schema: S, data: unknown): z.output<S>;
}

export interface BuildOptions {
  config: Config;
  db: GraphClient;
  logger?: boolean | object;
  /** Overrides the inbox reader (tests). */
  inboxReader?: InboxReader;
  /** Overrides the inbox place lookup (tests); still only used when INBOX_LOOKUP is on. */
  placeLookup?: PlaceLookup;
  /** Receives unexpected (500) errors, e.g. to report them to Sentry. */
  onError?: (error: unknown, context: { method: string; route: string }) => void;
  /** Overrides the geocoder and short-link resolver (tests). */
  geocoder?: Geocoder;
  resolveShortLink?: (url: string) => Promise<string | null>;
  /** Overrides the trip assistant's model (tests use a scripted fake). */
  assistantModel?: AssistantModel;
  /** Overrides the flight price provider and the clock (tests). */
  flightPrices?: Pick<FlightPricesOptions, "provider" | "today">;
  /** Overrides the search query embedder (tests); null means none. Otherwise it comes from the SEARCH_* / CLOUDFLARE_* settings. */
  queryEmbedder?: QueryEmbedder | null;
  /** Overrides the Telegram Bot API (tests); the bot is on only when TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are set. */
  telegramApi?: TelegramApi;
  /** Overrides the bus between API instances (tests); otherwise LIVE_BUS decides. */
  liveBus?: LiveBus | null;
  /** Overrides the clock the rate limiter uses (tests). */
  rateLimitClock?: () => number;
  /** Overrides how exchange rates are fetched (tests); they're fetched only when FX_RATES is on. */
  fxFetch?: typeof fetch;
  /** Overrides how card photos are fetched (tests); they're fetched only when MEDIA is on. */
  mediaFetch?: typeof fetch;
  /** A fake fetch for the weather archive; used only with CLIMATE=on. */
  climateFetch?: typeof fetch;
  /** Overrides how city ideas are fetched from Wikidata (tests); fetched only when IDEAS is on. */
  ideasFetch?: typeof fetch;
  /** Overrides trip setup's model (tests use a scripted fake); null means the rules planner only. */
  plannerModel?: PlannerModel | null;
  /** Overrides how web push messages are sent (tests); push is on only when VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set. */
  pushSender?: PushSender;
  /** Overrides how notices are emailed (tests); otherwise Postmark when POSTMARK_SERVER_TOKEN and REMINDERS_FROM_EMAIL are set. */
  mailer?: Mailer | null;
  /** Overrides the model that orders "Write it up" drafts (tests use a fake); null lists them as planned. */
  guideOrderer?: GuideOrderer | null;
  /** A fake fetch for the "Near you now" rain forecast; used only with NEARBY_WEATHER=on. */
  weatherFetch?: typeof fetch;
  /** Overrides how Turnstile tokens are checked with Cloudflare (tests); checked only when TURNSTILE_SECRET is set. */
  turnstileFetch?: typeof fetch;
  /** Overrides the taste quiz's persona writer (tests); null means the plain line only. */
  personaWriter?: PersonaWriter | null;
  /** Overrides the camera's model (tests use a fake); null turns the camera off. Otherwise Gemini with CAMERA_MODEL. */
  cameraModel?: CameraModel | null;
  /** Overrides how notices reach the native app (tests); otherwise the no-op sender until FCM sending is wired. */
  nativePushSender?: NativePushSender;
  /** Overrides the seed reader that starts a trip from a link or a screenshot (tests). */
  seedReader?: SeedReader;
}

/** The trip setup planner the settings ask for; null means the rules planner alone. */
export function choosePlanner(
  config: Config,
  gemini: Gemini | null,
  override?: PlannerModel | null,
  logs: Pick<PlannerModelOptions, "log" | "onRound"> = {},
): Planner | null {
  if (override !== undefined) return override ? createGeminiPlanner(override) : null;
  const provider = config.PLANNER_PROVIDER ?? (gemini ? "gemini" : "rules");
  if (provider === "gemini" && gemini) {
    return createGeminiPlanner(
      createGeminiPlannerModel(gemini, { model: config.PLANNER_MODEL, thinking: config.PLANNER_THINKING, timeoutMs: config.PLANNER_TIMEOUT_MS, ...logs }),
    );
  }
  return null;
}

export async function buildApp({
  config,
  db,
  logger = true,
  inboxReader,
  placeLookup,
  onError,
  geocoder,
  resolveShortLink,
  assistantModel,
  flightPrices,
  queryEmbedder,
  telegramApi,
  liveBus,
  rateLimitClock,
  fxFetch,
  mediaFetch,
  climateFetch,
  ideasFetch,
  plannerModel,
  pushSender,
  mailer,
  guideOrderer,
  weatherFetch,
  turnstileFetch,
  personaWriter,
  cameraModel,
  nativePushSender,
  seedReader,
}: BuildOptions): Promise<FastifyInstance> {
  preloadQueries(db.dialect);
  const app = Fastify({
    // Request logs never carry a location: the nearby route's query string is dropped (log-redact.ts).
    logger:
      logger === true
        ? withRedactedRequests({ level: config.LOG_LEVEL, formatters: { level: cloudSeverity } })
        : typeof logger === "object"
          ? withRedactedRequests(logger)
          : logger,
    // Only the proxies we know about: with `true`, the left-most X-Forwarded-For entry (which the client writes) would
    // become req.ip, and per-address rate limits could be dodged with a made-up header.
    trustProxy: config.TRUST_PROXY_HOPS > 0 ? (_address: string, hop: number) => hop < config.TRUST_PROXY_HOPS : false,
    bodyLimit: 64 * 1024,
    // Booking link ids (GET /go/:linkId) carry the whole search link, longer than the default 100.
    routerOptions: { maxParamLength: 4096 },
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

  // Rate limits per address: a general one for everything, and stricter ones for what anyone can call unsigned.
  const perMinute = config.RATE_LIMIT_PER_MINUTE ?? (config.NODE_ENV === "test" ? 0 : 600);
  if (perMinute > 0) {
    const limiter = new RateLimiter(rateLimitClock);
    const rules = publicRules(config.RATE_LIMIT_PUBLIC_PER_MINUTE);
    app.addHook("onRequest", async (req, reply) => {
      const route = req.routeOptions.url ?? "";
      if (route === "/health" || req.method === "OPTIONS") return;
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
  const bus =
    liveBus !== undefined
      ? liveBus
      : config.LIVE_BUS === "redis"
        ? await createRedisBus(config.LIVE_REDIS_URL ?? config.FALKORDB_URL, app.log)
        : null;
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
    // Guests (spec feature 2) can plan their own trips; inviting, calendars, the inbox address and Telegram need an account.
    if (user.guest && !guestMayCall(req.method, req.routeOptions.url)) throw signUpNeeded();
  });

  const ai = await openAiBudget(config, db, app.log);
  app.addHook("onClose", () => ai.close());
  // Every Gemini call below goes through the budget's meter, which counts its tokens and cost.
  const unmetered = createGemini(config);
  const gemini = unmetered ? ai.meter(unmetered) : null;
  const reader = inboxReader ?? (gemini ? createGeminiReader(gemini, { model: config.INBOX_MODEL }) : basicReader);
  // On by default when Gemini is set up; INBOX_LOOKUP=off turns it off.
  const lookupOn = config.INBOX_LOOKUP ? config.INBOX_LOOKUP === "on" : Boolean(gemini);
  const lookup = !lookupOn ? null : (placeLookup ?? (gemini ? createGeminiLookup(gemini, { model: config.INBOX_MODEL }) : null));
  const ctx: AppContext = {
    gemini,
    ai,
    files: await openFileStore(config, db),
    inboxReader: reader,
    seedReader: seedReader ?? (gemini ? createGeminiSeedReader(gemini, { model: config.SEED_MODEL ?? config.INBOX_MODEL }) : basicSeedReader),
    placeLookup: lookup,
    inbox: undefined as unknown as Inbox,
    chat: undefined as unknown as Chat,
    setup: undefined as unknown as TripSetup,
    taste: undefined as unknown as TasteService,
    places: createPlaces({
      repos,
      geocoder: geocoder ?? (config.GEOCODER === "nominatim" ? createNominatim({ userAgent: config.GEOCODER_USER_AGENT }) : noGeocoder),
      resolveShortLink,
    }),
    log: app.log,
    inject: (opts) => app.inject(opts),
    config,
    db,
    repos,
    auth,
    guards: createGuards(repos),
    flights: createFlightPrices({ config, repos, ...flightPrices }),
    media: createMedia({
      repos,
      enabled: (config.MEDIA ?? (config.NODE_ENV === "test" ? "off" : "on")) === "on",
      commons: { fetchImpl: mediaFetch ?? fetch, userAgent: config.GEOCODER_USER_AGENT },
      youtube: config.YOUTUBE_API_KEY ? { fetchImpl: mediaFetch ?? fetch, apiKey: config.YOUTUBE_API_KEY } : null,
      openverse:
        (config.OPENVERSE ?? "on") === "on"
          ? createOpenverse({ fetchImpl: mediaFetch ?? fetch, userAgent: config.GEOCODER_USER_AGENT, clientId: config.OPENVERSE_CLIENT_ID, clientSecret: config.OPENVERSE_CLIENT_SECRET })
          : null,
      log: app.log,
      notify: (tripId) => live.publish(tripId, { kind: "trip" }, "system"),
    }),
    climate: createClimate({
      repos,
      enabled: (config.CLIMATE ?? (config.NODE_ENV === "test" ? "off" : "on")) === "on",
      source: { fetchImpl: climateFetch ?? fetch, userAgent: config.GEOCODER_USER_AGENT },
      log: app.log,
    }),
    ideas: createIdeas({
      repos,
      enabled: (config.IDEAS ?? (config.NODE_ENV === "test" ? "off" : "on")) === "on",
      wikidata: { fetchImpl: ideasFetch ?? fetch, userAgent: config.GEOCODER_USER_AGENT },
      log: app.log,
      notify: (tripId) => live.publish(tripId, { kind: "activities" }, "system"),
    }),
    fx: createFx({ repos, enabled: (config.FX_RATES ?? (config.NODE_ENV === "test" ? "off" : "boc")) === "boc", ...(fxFetch ? { fetchImpl: fxFetch } : {}), log: app.log }),
    live,
    notify(tripId, change, by) {
      live.publish(tripId, change, by);
      // The agent's changes also show in trip chat as a small line.
      if (change.kind === "changeset") void ctx.chat.changeLine(tripId, change, by);
    },
    notices: notifierFromConfig(config, repos.notify, {
      ...(pushSender ? { pushSender } : {}),
      ...(nativePushSender ? { nativeSender: nativePushSender } : {}),
      ...(mailer !== undefined ? { mailer } : {}),
      telegram: config.TELEGRAM_BOT_TOKEN ? (telegramApi ?? createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE)) : null,
      log: app.log,
    }),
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

  ctx.inbox = createInbox(ctx);
  ctx.taste = createTasteService({
    repos,
    media: ctx.media,
    writer: personaWriter !== undefined ? personaWriter : gemini ? createGeminiPersonaWriter(gemini, { model: config.TASTE_MODEL }) : null,
    ai,
    log: app.log,
  });
  ctx.chat = createChat(ctx, {
    telegram: config.TELEGRAM_BOT_TOKEN ? (telegramApi ?? createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE)) : null,
  });
  const knownAreas = loadKnownAreas(config.SEED_DIR ?? fileURLToPath(new URL("../../../seed", import.meta.url)));
  ctx.setup = createTripSetup({
    db,
    repos,
    planner: choosePlanner(config, gemini, plannerModel, {
      log: (feature, err) => app.log.warn({ err, feature }, "trip setup: Gemini turned down a feature; planning without it"),
      onRound: (round) => app.log.info(round, "trip setup: Gemini round"),
    }),
    rules: createRulesPlanner(knownAreas),
    knownAreas,
    ensureIdeas: (tripId, codes) => ctx.ideas.ensure(tripId, codes),
    notify: (tripId, kind, by) => live.publish(tripId, { kind }, by),
    log: app.log,
    plannerTimeoutMs: config.PLANNER_TIMEOUT_MS,
  });
  const telegram =
    config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_WEBHOOK_SECRET
      ? createTelegramBot(ctx, telegramApi ?? createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE))
      : null;

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      if (error instanceof AiLimitError) reply.header("retry-after", String(error.retryAfter));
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
    authRoutes(scope, ctx, { turnstileFetch });
    tasteRoutes(scope, ctx);
    tripRoutes(scope, ctx);
    routeRoutes(scope, ctx);
    activityRoutes(scope, ctx);
    liveRoutes(scope, ctx);
    travelRoutes(scope, ctx);
    bookingsRoutes(scope, ctx);
    expenseRoutes(scope, ctx);
    reminderRoutes(scope, ctx);
    notifyRoutes(scope, ctx);
    todoRoutes(scope, ctx);
    mediaRoutes(scope, ctx);
    climateRoutes(scope, ctx);
    inboxRoutes(scope, ctx);
    seedRoutes(scope, ctx);
    fileRoutes(scope, ctx);
    shareRoutes(scope, ctx);
    telegramRoutes(scope, ctx, telegram);
    explorerRoutes(scope, ctx);
    stayRoutes(scope, ctx);
    mapRoutes(scope, ctx);
    calendarRoutes(scope, ctx);
    flightRoutes(scope, ctx);
    watchRoutes(scope, ctx);
    goRoutes(scope, ctx);
    bookingCheckoutRoutes(scope, ctx);
    assistantRoutes(scope, ctx, { model: assistantModel });
    chatRoutes(scope, ctx, { chat: ctx.chat, model: assistantModel, groupTaste: (tripId) => groupTasteSection(repos, tripId) });
    changeSetRoutes(scope, ctx);
    const search = searchRoutes(scope, ctx, { embedder: queryEmbedder });
    recommendRoutes(scope, ctx, { search });
    cameraRoutes(scope, ctx, {
      model: cameraModel !== undefined ? cameraModel : gemini ? createGeminiCameraModel(gemini, { model: config.CAMERA_MODEL }) : null,
    });
    guideRoutes(scope, ctx, {
      orderer: guideOrderer !== undefined ? guideOrderer : gemini ? createGeminiOrderer(gemini, { model: config.GUIDE_MODEL }) : null,
      sectionsFile:
        config.WIKIVOYAGE_SECTIONS_FILE ?? join(config.SEED_DIR ?? fileURLToPath(new URL("../../../seed", import.meta.url)), "wikivoyage-sections.json"),
    });
    nearbyRoutes(scope, ctx, { weatherFetch });
  });

  return app;
}
