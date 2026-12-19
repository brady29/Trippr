import { BOOKING_SITES } from "@gadaboo/rules";
import { z } from "zod";
import { webOriginProblems } from "./origins";

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

/** Empty strings (an unset CI variable) count as "not set". */
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), schema.optional());
/** A string with a default that an empty value (an unset repository variable in the deploy) also falls back to. */
const text = (fallback: string) => z.preprocess((v) => (v === "" ? undefined : v), z.string().default(fallback));

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.string().default("info"),

  /** Which Cypher database the repository layer talks to. */
  DB_DIALECT: z.enum(["falkordb", "neo4j"]).default("falkordb"),
  FALKORDB_URL: z.string().default("redis://localhost:6379"),
  FALKORDB_GRAPH: z.string().default("trippr"),
  NEO4J_URI: z.string().default("neo4j://localhost:7687"),
  NEO4J_USER: z.string().default("neo4j"),
  NEO4J_PASSWORD: z.string().default(""),
  NEO4J_DATABASE: z.string().optional(),
  DB_QUERY_TIMEOUT_MS: z.coerce.number().int().default(5000),

  /** Signs the tokens this API issues itself (dev sign-in and the demo account). */
  APP_JWT_SECRET: z.string().min(32, "APP_JWT_SECRET must be at least 32 characters"),
  /** Enables POST /auth/dev-login. Never turn this on in production. */
  AUTH_DEV_LOGIN: bool,
  /** External identity provider (Clerk): JWKS URL and issuer used to verify session tokens. */
  AUTH_JWKS_URL: optional(z.string().url()),
  AUTH_ISSUER: optional(z.string()),
  AUTH_AUDIENCE: optional(z.string()),

  /** Trip the read-only demo account can view; enables POST /auth/demo. */
  DEMO_TRIP_ID: optional(z.string()),

  /** Apply db/schema/<dialect>.cypher on startup (idempotent). */
  DB_AUTO_MIGRATE: bool,
  /** Run the idempotent seed on startup: reference data refreshed, routes only created once. */
  DB_AUTO_SEED: bool,
  /** Folder holding falkordb.cypher / neo4j.cypher; defaults to the repo's db/schema. */
  SCHEMA_DIR: optional(z.string()),
  /** Folder holding the seed JSON; defaults to the repo's seed/. */
  SEED_DIR: optional(z.string()),
  /** Fixed token for the one-time owner invite; random when unset. */
  SEED_OWNER_INVITE: optional(z.string()),

  /** The model that reads inbox messages and looks up the place behind each link. */
  INBOX_MODEL: text("gemini-4-hydrogen"),
  /**
   * Find the place behind each inbox link with Gemini's Google Search, Google Maps and URL context grounding:
   * website, tickets, reservations, a Google Maps link and a pin. Defaults to on when Gemini is set up.
   */
  INBOX_LOOKUP: optional(z.enum(["on", "off"])),
  /**
   * The inbound email service's base address, e.g. "abc123@inbound.postmarkapp.com".
   * Each trip gets "abc123+<trip token>@inbound.postmarkapp.com".
   */
  INBOX_EMAIL_ADDRESS: optional(z.string().email()),
  /** Shared secret the inbound email webhook must present. */
  INBOX_WEBHOOK_SECRET: optional(z.string().min(16)),
  /**
   * The domain of each person's own address, e.g. "trips.gadaboo.ca": someone with the username brady gets
   * brady@trips.gadaboo.ca (and brady+japan@… for one trip). Its MX record points at the inbound email service, which
   * posts to the same webhook. Without it nobody has an address of their own; the trip addresses still work.
   */
  INBOX_USER_DOMAIN: optional(
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "A domain like trips.example.com"),
  ),
  /**
   * Who the "Here's what I added" emails come from, e.g. "trips@gadaboo.ca" (a sender signature or verified domain in
   * Postmark). Needs POSTMARK_SERVER_TOKEN too; without either, nothing is sent and the inbox page is the only record.
   */
  INBOX_REPLY_FROM: optional(z.string().email()),
  /** At most this many emails a day from senders Gadaboo can't verify are read for one person; the rest are dropped. */
  INBOX_UNVERIFIED_DAILY_LIMIT: z.coerce.number().int().min(0).default(20),
  /**
   * At most this many emails a day to one trip's address are read from senders who aren't verified members (a
   * forward from a work address, a hotel writing back); the rest are dropped, and the first one dropped leaves a note.
   */
  INBOX_TRIP_UNVERIFIED_DAILY_LIMIT: z.coerce.number().int().min(0).default(100),
  /** The Telegram bot's token from @BotFather. Without it the bot is off. */
  TELEGRAM_BOT_TOKEN: optional(z.string().min(20)),
  /** Secret Telegram sends with each webhook call (X-Telegram-Bot-Api-Secret-Token). */
  TELEGRAM_WEBHOOK_SECRET: optional(z.string().min(16).regex(/^[A-Za-z0-9_-]+$/, "Letters, digits, _ and - only")),
  /** The bot's username without the @, for the links in the Inbox. */
  TELEGRAM_BOT_USERNAME: optional(z.string().regex(/^[A-Za-z0-9_]{5,32}$/)),
  /** When set, the API registers this webhook address with Telegram on startup. */
  TELEGRAM_WEBHOOK_URL: optional(z.string().url()),
  /** Telegram's API base; tests point it elsewhere. */
  TELEGRAM_API_BASE: z.string().url().default("https://api.telegram.org"),
  /**
   * The Instagram bot (Instagram API with Instagram Login). On only when the token, app secret and verify token are
   * all set. The token is the Gadaboo professional account's Instagram User access token (instagram_business_basic and
   * instagram_business_manage_messages). Long-lived tokens last 60 days: the API swaps it for a fresh one once a week,
   * checking when it starts and when a message arrives, and keeps the fresh one encrypted in the graph.
   */
  INSTAGRAM_ACCESS_TOKEN: optional(z.string().min(20)),
  /** The Meta app's Instagram app secret: every webhook call is signed with it (X-Hub-Signature-256). */
  INSTAGRAM_APP_SECRET: optional(z.string().min(16)),
  /** Any string, also typed into the App Dashboard; Meta sends it back when it checks the webhook address. */
  INSTAGRAM_VERIFY_TOKEN: optional(z.string().min(16)),
  /** Gadaboo's Instagram account, without the @, for the "Message us on Instagram" link. */
  INSTAGRAM_USERNAME: optional(z.string().regex(/^[A-Za-z0-9._]{1,30}$/)),
  /** How long the webhook waits for a message to be handled before answering Meta; the rest finishes after the answer. */
  INSTAGRAM_WEBHOOK_WAIT_MS: z.coerce.number().int().min(0).max(15_000).default(10_000),
  /** The Instagram Graph API with its version; tests point it elsewhere. */
  INSTAGRAM_API_BASE: z.string().url().default("https://graph.instagram.com/v27.0"),
  /** Look up titles and captions of TikTok and YouTube links. Defaults to true, or false when NODE_ENV=test. */
  INBOX_LINK_PREVIEWS: optional(z.enum(["true", "false"]).transform((v) => v === "true")),
  /**
   * Start a trip from a link or a screenshot (spec feature 5): POST /seed and POST /trips/:id/seed. On unless "off";
   * without Gemini only pasted text is read, for the cities it names.
   */
  SEED: optional(z.enum(["on", "off"])),
  /** The model that reads a seed link, text or file. Defaults to INBOX_MODEL. */
  SEED_MODEL: optional(z.string()),

  /**
   * Gemini, which every AI feature uses: trip setup, the trip assistant, and the inbox reader and link lookup.
   * On Google Cloud it runs on Vertex AI with the service account's credentials (Application Default Credentials,
   * no key) when VERTEX_PROJECT_ID or GOOGLE_CLOUD_PROJECT is set. For local development without Google Cloud,
   * GEMINI_API_KEY uses the Gemini Developer API instead. Neither: the AI features are off.
   */
  VERTEX_PROJECT_ID: optional(z.string()),
  GOOGLE_CLOUD_PROJECT: optional(z.string()),
  /** Vertex AI location for Gemini: "global" (recommended) or a region such as "us-central1". */
  VERTEX_REGION: text("global"),
  GEMINI_API_KEY: optional(z.string()),

  /**
   * Which AI provider the Model uses: gemini or anthropic. Unset: Gemini when it is set up, otherwise Claude when
   * ANTHROPIC_API_KEY is set. Every feature asks the same Model either way (see src/ai), so this is the only switch.
   */
  AI_PROVIDER: optional(z.enum(["gemini", "anthropic"])),
  /** The Anthropic API key, for AI_PROVIDER=anthropic (locally, `ant auth login` works without one). */
  ANTHROPIC_API_KEY: optional(z.string()),
  /** The Claude model every feature uses when the provider is anthropic. */
  CLAUDE_MODEL: text("claude-opus-5-5"),

  /**
   * Tracing (OpenTelemetry): where to send spans over OTLP/HTTP, such as https://otlp-gateway.grafana.net/otlp or a
   * local collector. Unset: tracing is off and its SDK is never loaded. A backend's key goes in
   * OTEL_EXPORTER_OTLP_HEADERS (read by the exporter itself). See docs/operations.md.
   */
  OTEL_EXPORTER_OTLP_ENDPOINT: optional(z.string().url()),
  /** The share of requests traced, 0 to 1 (default 1). A caller's sampled traceparent is always followed. */
  OTEL_TRACES_SAMPLER_ARG: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().min(0).max(1).default(1)),

  /** Trip assistant kill switch. Unset: on when Gemini is set up. */
  ASSISTANT_ENABLED: optional(z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1")),
  ASSISTANT_MODEL: text("gemini-4-neon"),
  /**
   * Whether the agent makes editors' changes straight away (with Undo). off: every change comes back as a card to
   * apply, for everyone. Unset means on.
   */
  AGENT_DIRECT_CHANGES: optional(z.enum(["on", "off"])),
  /**
   * Trip chat (feature 7): a group chat in each trip with @mentions, #references, photos and @gadaboo, and "Ask the
   * editors in chat" in the agent panel. Unset or off: no Chat tab, and the chat routes answer 404.
   */
  CHAT: optional(z.enum(["on", "off"])),
  /**
   * Chromium (or Chrome) for the Gadaboo agent's Google Flights search, such as /usr/bin/chromium. Unset: the
   * search_flights tool returns the Google Flights link without reading fares.
   */
  FLIGHT_SEARCH_BROWSER: optional(z.string()),
  /** How long one Google Flights search may take in all, browser start included, in milliseconds. */
  FLIGHT_SEARCH_TIMEOUT_MS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(2_000).default(30_000)),

  /**
   * Trip setup planner, which reads the new-trip quiz and drafts the route, stays, ideas and flight estimates.
   * gemini: Gemini with Gadaboo's own lookups plus Google Maps and Search grounding. rules: no model.
   * Unset: gemini when Gemini is set up, else rules.
   */
  PLANNER_PROVIDER: optional(z.enum(["gemini", "rules"])),
  PLANNER_MODEL: text("gemini-4-neon"),
  /**
   * How hard the planner thinks on each round. A plan takes several rounds of lookups, so the model's full default
   * depth on every round can run past the time limit; low keeps a plan to about a minute.
   */
  PLANNER_THINKING: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["minimal", "low", "medium", "high"]).default("low")),
  /**
   * How long the planner may take before its draft (the rules' plan) stands, in milliseconds. The group already sees
   * that draft while the planner works, so a slow plan costs a better route, not a blank page.
   */
  PLANNER_TIMEOUT_MS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(5_000).default(90_000)),
  /** Model requests per plan: its lookup rounds plus the answer. Fewer rounds is a faster plan with fewer lookups. */
  PLANNER_MAX_ROUNDS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(2).max(20).default(6)),
  /** Old name for AI_MEMBER_AGENT_TURNS, still read when that isn't set. */
  ASSISTANT_DAILY_LIMIT: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).optional()),

  /**
   * The AI budget (services/ai-budget.ts): every Gemini call counts against the caller's daily allowance (UTC days)
   * and Gadaboo's daily spend. Past 80% of AI_DAILY_BUDGET_USD guests are paused; past 100% only members can use AI.
   */
  AI_DAILY_BUDGET_USD: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().min(0).default(15)),
  /** Per signed-in member per day: agent turns (default 60, or ASSISTANT_DAILY_LIMIT), setups, inbox or seed reads, camera reads. */
  AI_MEMBER_AGENT_TURNS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).optional()),
  AI_MEMBER_SETUPS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(6)),
  AI_MEMBER_READS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(40)),
  AI_MEMBER_CAMERA: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(40)),
  /** The same for guests (people trying Gadaboo without an account). */
  AI_GUEST_AGENT_TURNS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(15)),
  AI_GUEST_SETUPS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(2)),
  AI_GUEST_READS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(5)),
  AI_GUEST_CAMERA: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(10)),
  /** New guest accounts per address per day. */
  AI_GUESTS_PER_IP: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(3)),
  /**
   * Gemini prices in US dollars per million tokens, as JSON: {"<model>": {"input": 0.3, "output": 2.5}}. "*" is the
   * price for models not listed. Thinking tokens count as output. Only used to estimate spend.
   */
  AI_PRICES_JSON: optional(z.string()),
  /** Where the counters live: redis (LIVE_REDIS_URL, else FALKORDB_URL) or graph (:Usage nodes). Defaults to redis when LIVE_BUS=redis. */
  AI_USAGE_STORE: optional(z.enum(["redis", "graph"])),

  /**
   * Private Cloud Storage bucket for files Gadaboo keeps (chat photos), served through GET /files/:id with signed
   * URLs. Unset: files go to UPLOADS_DIR (a local folder, for development and tests; off in production unless set).
   */
  UPLOADS_BUCKET: optional(z.string().regex(/^[a-z0-9][a-z0-9._-]{1,220}$/, "A bucket name, without gs://")),
  UPLOADS_DIR: optional(z.string()),

  /**
   * Semantic search (docs/data-platform.md, "Semantic search"). The query embedder turns a question into a vector with
   * the model that embedded the places (BGE-M3). Unset: Cloudflare Workers AI when CLOUDFLARE_ACCOUNT_ID and
   * CLOUDFLARE_API_TOKEN are both set, otherwise none and search matches words only. "fake" is for tests and
   * the end-to-end run. The token is a secret: environment only, never a file.
   */
  SEARCH_EMBEDDER: optional(z.enum(["cloudflare", "fake", "off"])),
  CLOUDFLARE_ACCOUNT_ID: optional(z.string()),
  CLOUDFLARE_API_TOKEN: optional(z.string()),
  CLOUDFLARE_EMBED_MODEL: z.string().default("@cf/baai/bge-m3"),
  /** Vector size of the fake embedder (it must match the fake vectors that were loaded). */
  SEARCH_FAKE_DIMS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(2).max(4096).default(64)),
  /** The question's embedding must arrive within this, or the answer falls back to words only. */
  SEARCH_EMBED_TIMEOUT_MS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(100).default(2500)),
  /** auto: the database's vector index, the exact in-memory scan when filtered or if the index fails; or force one. */
  SEARCH_VECTOR_PATH: z.enum(["auto", "index", "exact"]).default("auto"),
  /** How long the API reuses what it knows about the loaded vectors; a new load shows up within this (tests set 0). */
  SEARCH_STATE_TTL_MS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(10_000)),
  /** Searches per member per minute (429 above this). */
  SEARCH_RATE_PER_MINUTE: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(1).default(30)),
  /** Meaning-based searches (the ones that call the embedder) per member per UTC day; above it, words only. */
  SEARCH_DAILY_LIMIT: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(150)),

  /** Sentry project DSN; errors are only reported when it is set. */
  SENTRY_DSN: optional(z.string().url()),
  /** Release name sent with errors (the deploy sets the commit SHA). */
  SENTRY_RELEASE: optional(z.string()),

  /** Finds pins for activities: OpenStreetMap's Nominatim, or none (tests, offline). */
  GEOCODER: z.enum(["nominatim", "none"]).default("nominatim"),
  /** Nominatim's usage policy asks for a User-Agent that names the app. */
  GEOCODER_USER_AGENT: z.string().default("Gadaboo (https://github.com/brady29/gadaboo)"),

  /**
   * Flight price history (docs/flight-prices-provider-spike.md). Off by default; when on, the history
   * endpoints answer and the web shows the chart. The daily job is a separate process (flight-snapshots).
   */
  FLIGHT_PRICES_ENABLED: bool,
  /** "travelpayouts" needs TRAVELPAYOUTS_TOKEN; "demo" serves clearly labelled sample data. */
  FLIGHT_PRICES_PROVIDER: z.enum(["travelpayouts", "demo"]).default("travelpayouts"),
  /** Secret: the Travelpayouts Data API token. Read from the environment only. */
  TRAVELPAYOUTS_TOKEN: optional(z.string()),
  /** Most provider requests the job makes per UTC day. */
  FLIGHT_PRICES_DAILY_BUDGET: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(300)),
  /** Days searched either side of each flight's planned date. */
  FLIGHT_PRICES_WINDOW_DAYS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).max(7).default(3)),
  /** Minimum gap between provider requests, to stay under its rate limit. */
  FLIGHT_PRICES_MIN_INTERVAL_MS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(250)),
  /** A snapshot this many percent below the previous low raises a price-drop notice. */
  FLIGHT_PRICES_DROP_PCT: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().min(1).max(90).default(15)),

  /**
   * Live hotel rates (docs/hotel-prices-provider-spike.md). "none" (the default): no provider, so a stay watch follows
   * the area's typical price from Inside Airbnb, checked when the stay data loads. A real provider slots in behind
   * services/hotels/provider.ts and adds its name here.
   */
  HOTEL_PRICES_PROVIDER: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["none"]).default("none")),

  /**
   * Booking inside Gadaboo (spec feature 3, step 2; docs/booking-partners-spike.md). "none" (the default): no Book
   * button, booking links go to the sites as before. "demo": a fake provider with made-up offers and a local checkout
   * page that takes no payment, for tests and local demos (refused in production). A real provider slots in behind
   * services/booking/provider.ts and adds its name here.
   */
  BOOKING_PROVIDER: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["none", "demo"]).default("none")),
  /**
   * The secret that signs the booking provider's webhook calls (POST /webhooks/booking/:provider); a secret. For the
   * demo provider it is optional: unset, one is derived from APP_JWT_SECRET.
   */
  BOOKING_WEBHOOK_SECRET: optional(z.string().min(16)),

  /**
   * Requests per minute from one address to the API as a whole (429 above it); 0 turns the limits off.
   * Defaults to 600, or off when NODE_ENV=test.
   */
  RATE_LIMIT_PER_MINUTE: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).optional()),
  /**
   * How many proxies in front of the API to trust for the client's address (X-Forwarded-For). Cloud Run has one
   * (Google's front end), so the address it appended is the client's; anything further left was sent by the client
   * and is ignored. 0 trusts none (the socket address).
   */
  TRUST_PROXY_HOPS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).max(5).default(1)),
  /** Requests per minute from one address to the sign-in shortcuts and invite links (calendar feeds get 3x, webhooks 6x). */
  RATE_LIMIT_PUBLIC_PER_MINUTE: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(1).default(20)),

  /**
   * Shares live updates and presence between API instances over Redis pub/sub, so the API can run more than one
   * instance. "redis" uses LIVE_REDIS_URL, or FALKORDB_URL (FalkorDB is a Redis server); "memory" (the default)
   * keeps them in this process, which is right for one instance.
   */
  LIVE_BUS: z.enum(["memory", "redis"]).default("memory"),
  LIVE_REDIS_URL: optional(z.string()),

  /**
   * The daily reminders job (dist/reminders.js) sends digests to each trip's linked Telegram chats (with the bot set
   * up) and, when these are set, by email through Postmark to members who opt in. The token is a secret. The API uses
   * the same token for the inbox's replies (INBOX_REPLY_FROM).
   */
  POSTMARK_SERVER_TOKEN: optional(z.string()),
  REMINDERS_FROM_EMAIL: optional(z.string().email()),
  POSTMARK_API_BASE: z.string().default("https://api.postmarkapp.com"),

  /**
   * Web push (spec P3): the VAPID key pair from `pnpm vapid-keys`. Both set: members can turn on notifications in
   * their browser. Unset: web push is off and notices go by Telegram and email only. The private key is a secret.
   */
  VAPID_PUBLIC_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{80,100}$/, "A base64url P-256 public key (from pnpm vapid-keys)")),
  VAPID_PRIVATE_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{40,50}$/, "A base64url P-256 private key (from pnpm vapid-keys)")),
  /** Who push services can contact about this server's messages: an https: address or mailto:. Defaults to PUBLIC_WEB_URL when it is https. */
  VAPID_SUBJECT: optional(z.string().regex(/^(https:|mailto:)/, "An https: address or a mailto: address")),

  /**
   * Default exchange rates for expenses: "boc" fetches the Bank of Canada's daily averages (public, no key) at most
   * once a day; "off" uses the built-in rough table. Defaults to boc, or off when NODE_ENV=test.
   */
  FX_RATES: optional(z.enum(["boc", "off"])),

  /**
   * What each month is usually like in a city, shown on a route's stops: averages of ten years of daily records from
   * Open-Meteo's historical weather API (no key; free for non-commercial use). "on" looks a city up once and keeps
   * the answer; "off" shows nothing new. Defaults to on, or off when NODE_ENV=test.
   */
  CLIMATE: optional(z.enum(["on", "off"])),

  /**
   * "Near you now" on the Today page puts indoor places first when rain is coming: Open-Meteo's forecast (no key),
   * asked about the area only (the point rounded to about 10 km) and kept 30 minutes. "off" ranks without the weather.
   * Defaults to on, or off when NODE_ENV=test.
   */
  NEARBY_WEATHER: optional(z.enum(["on", "off"])),

  /**
   * Photos and short clips on swipe cards from Wikidata and Wikimedia Commons (public APIs, no key). "on" looks them
   * up (once per place, cached); "off" shows only clips the group shared. Defaults to on, or off when NODE_ENV=test.
   */
  MEDIA: optional(z.enum(["on", "off"])),
  /**
   * YouTube Data API key (a secret): with it, swipe cards also show short YouTube videos whose title names the
   * place. Each search costs 100 of a key's 10,000 free daily units; results are cached with the rest of the media.
   */
  YOUTUBE_API_KEY: optional(z.string().min(10)),
  /**
   * Openly licensed photos from Flickr and other collections, found through Openverse (api.openverse.org), for swipe
   * cards Wikimedia has few photos for. "on" asks it (no key needed; anonymous use is limited per address); "off"
   * doesn't. Defaults to on wherever MEDIA is on.
   */
  OPENVERSE: optional(z.enum(["on", "off"])),
  /** Picks (seed/picks/, docs/picks.md) added to a trip's ideas when a route first visits a city: "on" (default) or "off". */
  PICKS: optional(z.enum(["on", "off"])),
  /**
   * A registered Openverse application's id and secret (the secret is a secret): with both, searches count against
   * the app's own limits instead of the anonymous ones shared with whoever else uses the same address.
   */
  OPENVERSE_CLIENT_ID: optional(z.string().min(8)),
  OPENVERSE_CLIENT_SECRET: optional(z.string().min(8)),

  /**
   * Ideas for cities the catalogue doesn't cover: the first time a route goes somewhere new, its best-known sights are
   * looked up on Wikidata (public, no key) and added to the trip's library. Defaults to on, or off when NODE_ENV=test.
   */
  IDEAS: optional(z.enum(["on", "off"])),

  /**
   * Guides (spec feature 10). Gadaboo's admins, as comma-separated user ids: they review public guides at
   * /admin/guides and are told when one is reported. Unset: no public guide can be approved.
   */
  ADMIN_USER_IDS: z.preprocess(
    (v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : []),
    z.array(z.string().min(1).max(128)),
  ),
  /** The model that puts a finished trip's ideas in order for "Write it up". It only orders; it writes no words. */
  GUIDE_MODEL: text("gemini-4-hydrogen"),
  /**
   * Wikivoyage's See, Eat and Get around sections for the pipeline's cities, from `gadaboo-data wikivoyage-sections`.
   * Defaults to <SEED_DIR>/wikivoyage-sections.json; without the file, cities show no Wikivoyage text.
   */
  WIKIVOYAGE_SECTIONS_FILE: optional(z.string()),
  /**
   * Affiliate parameters for booking links (Feature 3, step 1; docs/operations.md, "Affiliate links"): JSON mapping a
   * site to the query parameters its programme gives, e.g. {"booking":{"aid":"123"},"tripcom":{"Allianceid":"1","SID":"2"}}.
   * Sites: those in BOOKING_SITE (packages/rules/src/booking-links.ts). When set, booking links go through
   * GET /go/:linkId, which counts the click and adds the parameters; unset, links go straight to the sites as before.
   */
  AFFILIATES_JSON: z.preprocess(
    (v) => {
      if (v === undefined || v === "") return undefined;
      if (typeof v !== "string") return v;
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    },
    z
      .record(
        z.string().refine((site) => BOOKING_SITES.includes(site), { message: `Unknown site; one of ${BOOKING_SITES.join(", ")}` }),
        z.record(z.string().min(1).max(64), z.string().min(1).max(200)),
      )
      .optional(),
  ),
  /**
   * Shareable trips (feature 13): owners can make a public, read-only link to a route (/t/<slug> on the web), list it
   * in the gallery of popular trips, and anyone signed in can copy it into a trip of their own. Off when unset.
   */
  SHARES: optional(z.enum(["on", "off"])),
  /**
   * Starting without signing in (spec feature 2): POST /auth/guest makes a guest account for this device. "off" closes
   * it (guests who already have one keep it). Unset: on, except in production without TURNSTILE_SECRET.
   */
  GUESTS: optional(z.enum(["on", "off"])),
  /**
   * Cloudflare Turnstile, which checks that a new guest is a person: the site key goes to the web app through
   * /auth/config, and the secret (a secret) checks each token on the server. Unset: guests aren't checked (dev, tests).
   */
  TURNSTILE_SITE_KEY: optional(z.string().min(8)),
  TURNSTILE_SECRET: optional(z.string().min(8)),
  /** Cloudflare's token check; tests point it elsewhere. */
  TURNSTILE_VERIFY_URL: z.string().url().default("https://challenges.cloudflare.com/turnstile/v0/siteverify"),
  /** The model that writes each person's persona line from their taste quiz (a short, cheap call). */
  TASTE_MODEL: text("gemini-4-hydrogen"),

  /**
   * The camera (spec feature 8): the model that translates menus and signs and says what a photo shows (with Google
   * Search grounding). Off without Gemini. Photos are never kept; each read counts against AI_MEMBER_CAMERA.
   */
  CAMERA_MODEL: text("gemini-4-hydrogen"),
  /**
   * Push to the native app (spec feature 8): a Firebase service account's JSON key (a secret), for sending by Firebase
   * Cloud Messaging's HTTP v1 API. Device tokens are stored either way; until a sender is wired to this, nothing is
   * sent to them (services/notify/native.ts).
   */
  FCM_SERVICE_ACCOUNT: optional(z.string()),

  /**
   * Comma-separated origins of the web app, allowed by CORS. An entry may be a narrow pattern with one "*" for
   * preview deployments, e.g. https://gadaboo-git-*-brady-e9fc.vercel.app (see origins.ts for what is allowed).
   */
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  /** Base URL of the web app, used to build invite links. */
  PUBLIC_WEB_URL: z.string().default("http://localhost:3000"),
  /** Public base URL of this API, for calendar feed links; defaults to the address each request came in on. */
  PUBLIC_API_URL: optional(z.string().url()),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment:\n${issues}`);
  }
  const config = parsed.data;
  if (config.NODE_ENV === "production" && config.AUTH_DEV_LOGIN) {
    throw new Error("AUTH_DEV_LOGIN must be off in production");
  }
  if (config.NODE_ENV === "production" && config.SEARCH_EMBEDDER === "fake") {
    throw new Error("SEARCH_EMBEDDER=fake must not be used in production");
  }
  if (config.NODE_ENV === "production" && config.BOOKING_PROVIDER === "demo") {
    throw new Error("BOOKING_PROVIDER=demo must not be used in production: its bookings are made up");
  }
  if (Boolean(config.VAPID_PUBLIC_KEY) !== Boolean(config.VAPID_PRIVATE_KEY)) {
    throw new Error("VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY go together: set both, or neither");
  }
  if (Boolean(config.TURNSTILE_SITE_KEY) !== Boolean(config.TURNSTILE_SECRET)) {
    throw new Error("TURNSTILE_SITE_KEY and TURNSTILE_SECRET go together: set both, or neither");
  }
  if (config.FCM_SERVICE_ACCOUNT && !fcmServiceAccountValid(config.FCM_SERVICE_ACCOUNT)) {
    throw new Error("FCM_SERVICE_ACCOUNT must be a Firebase service account's JSON key (with project_id, client_email and private_key)");
  }
  const originProblems = webOriginProblems(config.WEB_ORIGIN);
  if (originProblems.length) {
    throw new Error(`WEB_ORIGIN has a pattern that is too broad or malformed:\n${originProblems.map((p) => `  ${p}`).join("\n")}`);
  }
  if (config.AUTH_JWKS_URL && !config.AUTH_ISSUER) {
    throw new Error("AUTH_ISSUER is required when AUTH_JWKS_URL is set");
  }
  return config;
}

/** Whether a Firebase service account key looks whole (its secret part is never logged). */
function fcmServiceAccountValid(json: string): boolean {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    return ["project_id", "client_email", "private_key"].every((k) => typeof v[k] === "string" && (v[k] as string).length > 0);
  } catch {
    return false;
  }
}
