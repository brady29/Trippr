import { buildApp } from "./app";
import { connectWithRetry, prepareDatabase } from "./bootstrap";
import { loadConfig } from "./config";
import { startErrorReporting } from "./monitoring";
import { createTelegramApi } from "./services/telegram/api";

const config = loadConfig();
// Tracing first, so error reporting knows not to set up its own (Sentry runs on OpenTelemetry too).
const telemetry = config.OTEL_EXPORTER_OTLP_ENDPOINT
  ? (await import("./telemetry")).startTelemetry({ ratio: config.OTEL_TRACES_SAMPLER_ARG, release: config.SENTRY_RELEASE, environment: config.NODE_ENV })
  : null;
const errors = await startErrorReporting(config, { tracing: Boolean(telemetry) });
const startupLog = {
  info: (obj: unknown, msg?: string) => console.log(JSON.stringify({ level: 30, msg, ...(obj as object) })),
  warn: (obj: unknown, msg?: string) => console.warn(JSON.stringify({ level: 40, msg, ...(obj as object) })),
};

const connected = await connectWithRetry(config, startupLog);
const db = telemetry ? (await import("./telemetry/db")).traceQueries(connected) : connected;
await prepareDatabase(db, config, startupLog);
const app = await buildApp({ config, db, onError: errors?.capture });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await db.close();
  await errors?.close();
  await telemetry?.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: config.PORT, host: config.HOST });

// Point Telegram at this API. Safe to repeat on every start; a failure only means the bot waits for the next one.
if (config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_WEBHOOK_SECRET && config.TELEGRAM_WEBHOOK_URL) {
  createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE)
    .setWebhook(config.TELEGRAM_WEBHOOK_URL, config.TELEGRAM_WEBHOOK_SECRET)
    .then(() => app.log.info("telegram webhook registered"))
    .catch((e) => app.log.warn({ err: String(e) }, "telegram webhook registration failed"));
}
