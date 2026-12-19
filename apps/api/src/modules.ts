import { fileURLToPath } from "node:url";
import type { AppContext } from "./app";
import type { Config } from "./config";
import { createModel, type Model, type ModelAdapter } from "./ai";
import { createClaude, createClaudeAdapter } from "./ai/anthropic";
import { createGemini, createGeminiAdapter } from "./ai/gemini";
import { chooseProvider } from "./ai/provider";
import { createAssistant } from "./services/assistant/service";
import { createModelCameraModel, type CameraModel } from "./services/camera/model";
import { createChat } from "./services/chat/service";
import { createModelOrderer, type GuideOrderer } from "./services/guides/write-up";
import { createClimate } from "./services/climate/service";
import { createFlightPrices, type FlightPricesOptions } from "./services/flights/service";
import { createFx } from "./services/fx/service";
import { loadPicks } from "./services/ideas/picks";
import { createIdeas } from "./services/ideas/service";
import { basicReader, createModelReader, type InboxReader } from "./services/inbox/reader";
import { createPersonalInbox } from "./services/inbox/personal";
import { createInbox } from "./services/inbox/service";
import { createPostmarkMailer, type Mailer } from "./services/reminders/mailer";
import { createMedia } from "./services/media/service";
import { createMemberActions } from "./services/members";
import { createNominatim, noGeocoder, type Geocoder } from "./services/places/geocoder";
import { createPlaces } from "./services/places/service";
import { createRecommend } from "./services/recommend/service";
import type { QueryEmbedder } from "./services/search/embedder";
import { createSearch } from "./services/search/service";
import { basicSeedReader, createModelSeedReader, type SeedReader } from "./services/seed/reader";
import { createModelPlanner } from "./services/setup/model-planner";
import { createRulesPlanner } from "./services/setup/rules-planner";
import { createTripSetup } from "./services/setup/service";
import { loadKnownAreas } from "./services/setup/tools";
import type { Planner } from "./services/setup/types";
import { createModelPersonaWriter, type PersonaWriter } from "./services/taste/persona";
import { createTasteService } from "./services/taste/service";
import { createTelegramApi, type TelegramApi } from "./services/telegram/api";
import { createTelegramBot } from "./services/telegram/bot";
import { createInstagramApi, type InstagramApi } from "./services/instagram/api";
import { createInstagramBot } from "./services/instagram/bot";
import { createTokenKeeper } from "./services/instagram/token";

/**
 * The outside services the API fetches from on its own: exchange rates, card photos, the weather archive, Wikidata
 * city ideas, TikTok and YouTube link previews in the inbox, and short Google Maps links.
 */
export type FetchName = "fx" | "media" | "climate" | "ideas" | "linkPreviews" | "shortLinks";

/** What every module is built on: the request-independent parts of AppContext. */
export type AppBase = Pick<
  AppContext,
  "config" | "db" | "repos" | "auth" | "guards" | "live" | "notify" | "log" | "inject" | "user" | "parse" | "ai" | "files" | "notices"
>;

/** The modules createModules builds. */
export type AppModules = Omit<AppContext, keyof AppBase>;

/** Fakes and overrides for the modules (tests); production passes none and the settings decide. */
export interface ModuleOptions {
  /** Overrides the inbox reader. */
  inboxReader?: InboxReader;
  /**
   * Overrides the provider behind the Model that the trip assistant, trip setup, the inbox reader and the link lookup
   * ask (tests pass a scripted one); null means no Model. Otherwise it is Gemini when Gemini is set up.
   */
  modelAdapter?: ModelAdapter | null;
  /** Overrides the geocoder. */
  geocoder?: Geocoder;
  /** Overrides the flight price provider and the clock. */
  flightPrices?: Pick<FlightPricesOptions, "provider" | "today">;
  /** Overrides the search query embedder; null means none. Otherwise it comes from the SEARCH_* / CLOUDFLARE_* settings. */
  queryEmbedder?: QueryEmbedder | null;
  /** Overrides the Telegram Bot API; the bot is on only when TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are set. */
  telegramApi?: TelegramApi;
  /** Overrides the Instagram Graph API; the bot is on only when the INSTAGRAM_ACCESS_TOKEN, _APP_SECRET and _VERIFY_TOKEN are set. */
  instagramApi?: InstagramApi;
  /** Fake fetches for outside services. A fake turns its service on whatever the settings say. */
  fetches?: Partial<Record<FetchName, typeof fetch>>;
  /** Overrides the model that orders "Write it up" drafts (a fake); null lists them as planned. */
  guideOrderer?: GuideOrderer | null;
  /** Overrides the taste quiz's persona writer (a fake); null means the plain line only. */
  personaWriter?: PersonaWriter | null;
  /** Overrides the camera's model (a fake); null turns the camera off. Otherwise the Model when there is one. */
  cameraModel?: CameraModel | null;
  /** Overrides the seed reader that starts a trip from a link or a screenshot. */
  seedReader?: SeedReader;
  /** Overrides who sends the inbox's replies; null sends none. Otherwise Postmark, when its token and INBOX_REPLY_FROM are set. */
  inboxMailer?: Mailer | null;
}

/**
 * The fetch each outside service uses: its fake when one is given, the real fetch when the settings turn it on, and
 * null (off: no request leaves) otherwise. Each is on by default, and off when NODE_ENV=test.
 */
export function chooseFetches(config: Config, fakes: Partial<Record<FetchName, typeof fetch>> = {}): Record<FetchName, typeof fetch | null> {
  const test = config.NODE_ENV === "test";
  const on: Record<FetchName, boolean> = {
    fx: (config.FX_RATES ?? (test ? "off" : "boc")) === "boc",
    media: (config.MEDIA ?? (test ? "off" : "on")) === "on",
    climate: (config.CLIMATE ?? (test ? "off" : "on")) === "on",
    ideas: (config.IDEAS ?? (test ? "off" : "on")) === "on",
    linkPreviews: config.INBOX_LINK_PREVIEWS ?? !test,
    shortLinks: !test,
  };
  const pick = (name: FetchName) => fakes[name] ?? (on[name] ? fetch : null);
  return {
    fx: pick("fx"),
    media: pick("media"),
    climate: pick("climate"),
    ideas: pick("ideas"),
    linkPreviews: pick("linkPreviews"),
    shortLinks: pick("shortLinks"),
  };
}

/**
 * The provider behind the Model, as the settings ask (see ai/provider.ts), or null for no AI. Every call it makes is
 * metered by the AI budget, which counts its tokens and cost whichever provider it is.
 */
export function chooseAdapter({ config, ai, log }: Pick<AppBase, "config" | "ai" | "log">): ModelAdapter | null {
  const provider = chooseProvider(config);
  if (provider === "anthropic") {
    const m = config.CLAUDE_MODEL;
    return createClaudeAdapter(createClaude(config.ANTHROPIC_API_KEY), {
      models: { assistant: m, planner: m, inbox: m, lookup: m, seed: m, camera: m, guide: m, taste: m },
      record: ai.record,
      log,
    });
  }
  const unmetered = provider === "gemini" ? createGemini(config) : null;
  if (!unmetered) return null;
  return createGeminiAdapter(ai.meter(unmetered), {
    models: {
      assistant: config.ASSISTANT_MODEL,
      planner: config.PLANNER_MODEL,
      inbox: config.INBOX_MODEL,
      lookup: config.INBOX_MODEL,
      seed: config.SEED_MODEL ?? config.INBOX_MODEL,
      camera: config.CAMERA_MODEL,
      guide: config.GUIDE_MODEL,
      taste: config.TASTE_MODEL,
    },
    log,
  });
}

/** The trip setup planner the settings ask for; null means the rules planner alone. */
export function choosePlanner(config: Config, model: Model | null): Planner | null {
  const provider = config.PLANNER_PROVIDER ?? (model ? "gemini" : "rules");
  if (provider === "gemini" && model) return createModelPlanner(model, { name: config.PLANNER_MODEL, thinking: config.PLANNER_THINKING, rounds: config.PLANNER_MAX_ROUNDS });
  return null;
}

/** Builds every module, each after the ones it uses. */
export function createModules(base: AppBase, options: ModuleOptions = {}): AppModules {
  const { config, repos, log, live } = base;
  const fetches = chooseFetches(config, options.fetches);
  const userAgent = config.GEOCODER_USER_AGENT;

  // One Model for every AI feature: the trip assistant and trip chat, trip setup, the inbox and seed readers, the link
  // lookup, the camera, guide write-ups and persona lines, on Gemini or Claude (chooseAdapter).
  const adapter = options.modelAdapter !== undefined ? options.modelAdapter : chooseAdapter(base);
  const model = adapter ? createModel(adapter, { log, observe: base.ai.observe }) : null;

  const places = createPlaces({
    repos,
    geocoder: options.geocoder ?? (config.GEOCODER === "nominatim" ? createNominatim({ userAgent }) : noGeocoder),
    fetch: fetches.shortLinks,
  });
  // Changes made as a Member through this API's own routes: the inbox, the assistant and trip setup write only through these.
  const members = createMemberActions({ ...base, places });
  const fx = createFx({ repos, fetch: fetches.fx, log });
  const media = createMedia({
    repos,
    fetch: fetches.media,
    userAgent,
    youtubeApiKey: config.YOUTUBE_API_KEY ?? null,
    openverse: (config.OPENVERSE ?? "on") === "on" ? { clientId: config.OPENVERSE_CLIENT_ID, clientSecret: config.OPENVERSE_CLIENT_SECRET } : null,
    log,
    // A city's new cover photo shows on the trip's open pages.
    notify: (tripId) => live.publish(tripId, { kind: "trip" }, "system"),
  });
  const climate = createClimate({ repos, fetch: fetches.climate, userAgent, log });
  const seedDir = config.SEED_DIR ?? fileURLToPath(new URL("../../../seed", import.meta.url));
  const ideas = createIdeas({
    repos,
    fetch: fetches.ideas,
    userAgent,
    log,
    // PICKS=off leaves them out (the test harness does, so tests count only the seed's own ideas).
    ...((config.PICKS ?? "on") === "on" ? { picks: loadPicks(seedDir) } : {}),
    notify: (tripId) => live.publish(tripId, { kind: "activities" }, "system"),
  });
  const flights = createFlightPrices({ config, repos, ...options.flightPrices });

  const inboxReader = options.inboxReader ?? (model ? createModelReader(model) : basicReader);
  // On by default when there is a Model; INBOX_LOOKUP=off turns it off.
  const lookupModel = (config.INBOX_LOOKUP ? config.INBOX_LOOKUP === "on" : Boolean(model)) ? model : null;
  const inbox = createInbox({ ...base, places, members, inboxReader, lookupModel }, { linkPreviews: fetches.linkPreviews });
  const mailer =
    options.inboxMailer !== undefined
      ? options.inboxMailer
      : config.POSTMARK_SERVER_TOKEN && config.INBOX_REPLY_FROM
        ? createPostmarkMailer({ token: config.POSTMARK_SERVER_TOKEN, from: config.INBOX_REPLY_FROM, base: config.POSTMARK_API_BASE })
        : null;
  const personalInbox = createPersonalInbox({ ...base, inboxReader }, inbox, mailer);

  const knownAreas = loadKnownAreas(seedDir);
  const setup = createTripSetup({
    repos,
    members,
    live,
    planner: choosePlanner(config, model),
    rules: createRulesPlanner(knownAreas),
    knownAreas,
    ensureIdeas: (tripId, codes) => ideas.ensure(tripId, codes),
    notify: (tripId, kind, by) => live.publish(tripId, { kind }, by),
    log,
    plannerTimeoutMs: config.PLANNER_TIMEOUT_MS,
  });

  const search = createSearch({ repos, config, log, embedder: options.queryEmbedder });
  const taste = createTasteService({
    repos,
    media,
    writer: options.personaWriter !== undefined ? options.personaWriter : model ? createModelPersonaWriter(model) : null,
    ai: base.ai,
    log,
  });
  const recommend = createRecommend({ repos, search, log, quiz: (tripId) => taste.forRecommender(tripId) });
  // The trip assistant asks the same Model; it is off without one. In trip chat it answers as @gadaboo.
  const assistant = createAssistant({ ...base, places, members, lookupModel, inbox, inboxReader }, model);
  const seedReader = options.seedReader ?? (model ? createModelSeedReader(model) : basicSeedReader);
  const cameraModel = options.cameraModel !== undefined ? options.cameraModel : model ? createModelCameraModel(model) : null;
  const guideOrderer = options.guideOrderer !== undefined ? options.guideOrderer : model ? createModelOrderer(model) : null;
  const telegramApi = config.TELEGRAM_BOT_TOKEN ? (options.telegramApi ?? createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE)) : null;
  const chat = createChat(base, { telegram: telegramApi });
  const telegram =
    config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_WEBHOOK_SECRET
      ? createTelegramBot({ ...base, inbox, inboxReader, chat }, telegramApi ?? createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE))
      : null;
  const igApi = options.instagramApi ?? createInstagramApi(config.INSTAGRAM_API_BASE);
  const igTokens =
    config.INSTAGRAM_ACCESS_TOKEN && config.INSTAGRAM_APP_SECRET && config.INSTAGRAM_VERIFY_TOKEN
      ? createTokenKeeper(repos.instagram, config.INSTAGRAM_ACCESS_TOKEN, config.INSTAGRAM_APP_SECRET, igApi, log)
      : null;
  const instagram = igTokens ? createInstagramBot({ ...base, inbox, inboxReader }, igApi, igTokens) : null;
  // Check the token when the API starts too, so it stays fresh while the group uses Gadaboo but sends no Reels.
  void igTokens?.maybeRefresh();
  // Finish any message an earlier instance stopped part way through.
  void instagram?.sweep();

  return {
    places,
    members,
    fx,
    media,
    climate,
    ideas,
    flights,
    inboxReader,
    lookupModel,
    inbox,
    personalInbox,
    setup,
    search,
    recommend,
    assistant,
    telegram,
    instagram,
    taste,
    seedReader,
    chat,
    cameraModel,
    guideOrderer,
  };
}
