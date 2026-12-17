/**
 * The daily reminders, run as a Cloud Run Job (node dist/reminders.js) on a
 * morning schedule, or by hand (pnpm reminders).
 *
 *   --dry-run        work out each trip's digest and print it; nothing is sent or recorded
 *   --trip ID        one trip only
 *   --today DATE     pretend it's this day (YYYY-MM-DD), for trying it out
 *
 * Digests go to each trip's linked Telegram chats when the bot is set up
 * (TELEGRAM_BOT_TOKEN), and by email to members who opted in when
 * POSTMARK_SERVER_TOKEN and REMINDERS_FROM_EMAIL are set, and by web push to
 * members who turn the digest on for their devices (VAPID_PUBLIC_KEY and
 * VAPID_PRIVATE_KEY). Exit code 1 means some sends failed.
 */
import { loadConfig } from "./config";
import { createGraphClient } from "./db";
import { createRepositories } from "./repositories";
import { createFlightPrices } from "./services/flights/service";
import { notifierFromConfig } from "./services/notify/service";
import { createPostmarkMailer } from "./services/reminders/mailer";
import { runReminders } from "./services/reminders/service";
import { openFileStore } from "./services/uploads";
import { createTelegramApi } from "./services/telegram/api";

const log = {
  info: (obj: unknown, msg?: string) => console.log(JSON.stringify({ level: 30, msg, ...(obj as object) })),
  warn: (obj: unknown, msg?: string) => console.warn(JSON.stringify({ level: 40, msg, ...(obj as object) })),
};

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const config = loadConfig();
const today = option("--today") ?? new Date().toISOString().slice(0, 10);
const db = await createGraphClient(config);
let exitCode = 0;
try {
  const repos = createRepositories(db);
  const telegram = config.TELEGRAM_BOT_TOKEN ? createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE) : null;
  const mailer =
    config.POSTMARK_SERVER_TOKEN && config.REMINDERS_FROM_EMAIL
      ? createPostmarkMailer({ token: config.POSTMARK_SERVER_TOKEN, from: config.REMINDERS_FROM_EMAIL, base: config.POSTMARK_API_BASE })
      : null;
  const result = await runReminders(
    {
      repos,
      flights: createFlightPrices({ config, repos, today: () => today }),
      telegram,
      mailer,
      publicWebUrl: config.PUBLIC_WEB_URL,
      notify: notifierFromConfig(config, repos.notify, { telegram, mailer, log, today: () => today }),
      files: await openFileStore(config, db),
    },
    { today, dryRun: args.includes("--dry-run"), ...(option("--trip") ? { tripId: option("--trip")! } : {}), log },
  );
  log.info(result, "reminders done");
  if (result.failures) exitCode = 1;
} catch (error) {
  log.warn({ err: error instanceof Error ? error.message : String(error) }, "reminders failed");
  exitCode = 1;
} finally {
  await db.close();
}
process.exit(exitCode);
