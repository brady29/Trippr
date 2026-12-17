import { randomBytes } from "node:crypto";
import { NOTICE_CHANNELS, notificationSettings, type NoticeChannel, type NoticeKind, type NotificationSettings, type PushPayload } from "@gadaboo/contracts";
import type { Config } from "../../config";
import type { NotifyRepository } from "../../repositories/notify";
import { createPostmarkMailer, type Mailer } from "../reminders/mailer";
import { createTelegramApi, type TelegramApi } from "../telegram/api";
import { nativePushFromConfig, nativeTarget, type NativePushSender } from "./native";
import { createWebPushSender, type PushSender, type PushTarget } from "./push";
import { noticeEmail, noticeSentId, noticeTelegram, pushPayload, telegramChunks } from "./text";

/**
 * Something worth telling one member about. Later features send these:
 * chat mentions and messages (feature 7), price drops (12), changes the agent
 * made for someone else (1), and the daily digest (reminders).
 */
export interface Notice {
  kind: NoticeKind;
  /** The trip it is about, if any. */
  tripId: string | null;
  /** Short: the notification's title and the email's subject. */
  title: string;
  body: string;
  /** Where it leads: a path in the web app ("/trips/abc/chat") or a full address. */
  url: string;
  /** The same key for the same member on the same day (UTC) goes out once. */
  dedupeKey: string;
  /** Email wording when it should differ from the title and body (the digest keeps its own). */
  email?: { subject: string; text: string; html: string };
  /** Telegram wording when it should differ. */
  telegram?: string;
}

export interface SendOptions {
  /** Channels to leave out this time, whatever the member chose (the digest's email needs the trip's opt-in too). */
  skip?: readonly NoticeChannel[];
  /** The day the dedupe key counts for (YYYY-MM-DD); today in UTC unless given. */
  day?: string;
}

type Counts = Record<NoticeChannel, number>;

export interface SendResult {
  /**
   * sent: at least one message got through. off: nothing to send to (the kind is off, or no device, chat or email).
   * duplicate: already sent today. failed: every attempt failed, and it can be tried again.
   */
  status: "sent" | "off" | "duplicate" | "failed";
  sent: Counts;
  failed: Counts;
  /** Browsers dropped because their push service said the subscription is gone. */
  expired: number;
}

export interface Notifier {
  /** The channels set up on this server. */
  available: Record<NoticeChannel, boolean>;
  /** The VAPID public key browsers subscribe with; null when web push is off. */
  publicKey: string | null;
  /** Send a notice to one member by the channels they chose for its kind. Never throws for a failed channel. */
  send(userId: string, notice: Notice, options?: SendOptions): Promise<SendResult>;
  /** A test notification to every browser the member turned notifications on in (no settings, no dedupe). */
  test(userId: string): Promise<SendResult>;
  /** Forget which notices went out before this day (YYYY-MM-DD). */
  prune(before: string): Promise<void>;
}

/** What the notifier reads and writes (the notify repository; unit tests use a map). */
export type NotifyStore = Pick<NotifyRepository, "settings" | "pushList" | "pushDrop" | "telegramChats" | "claim" | "release" | "prune">;

type Log = { warn(obj: unknown, msg?: string): void };

export interface NotifierDeps {
  store: NotifyStore;
  /** Null when web push isn't set up (no VAPID keys). */
  push: { sender: PushSender; publicKey: string } | null;
  /** Push to the native app's device tokens (feature 8); left out, or the no-op sender, means none is sent. */
  native?: NativePushSender | null;
  /** Null when the bot isn't set up. */
  telegram: TelegramApi | null;
  /** Null when outgoing email isn't set up. */
  mailer: Mailer | null;
  publicWebUrl: string;
  today?: () => string;
  log?: Log;
}

/** How long a push service keeps trying to deliver a notice to a device that is off. */
const PUSH_TTL_SECONDS = 24 * 60 * 60;

/** A member's settings from what is stored (JSON), over the defaults. */
export function readSettings(json: string | null | undefined): NotificationSettings {
  return notificationSettings(parseStored(json));
}

export function parseStored(json: string | null | undefined): unknown {
  if (!json) return {};
  try {
    return JSON.parse(json);
  } catch {
    return {};
  }
}

const zero = (): Counts => ({ push: 0, telegram: 0, email: 0 });
const total = (c: Counts) => NOTICE_CHANNELS.reduce((n, ch) => n + c[ch], 0);

export function createNotifier(deps: NotifierDeps): Notifier {
  const { store } = deps;
  const today = deps.today ?? (() => new Date().toISOString().slice(0, 10));
  const native = deps.native?.enabled ? deps.native : null;
  const available: Record<NoticeChannel, boolean> = { push: Boolean(deps.push || native), telegram: Boolean(deps.telegram), email: Boolean(deps.mailer) };

  /** The devices a notice can reach: browsers when web push is on, native tokens of the kinds the native sender reaches. */
  const reachable = (targets: (PushTarget & { kind?: string })[]) =>
    targets.filter((t) => {
      const app = nativeTarget(t.endpoint);
      return app ? Boolean(native?.kinds.includes(app.kind)) : Boolean(deps.push);
    });

  async function pushTo(targets: PushTarget[], payload: string, result: SendResult, userId: string) {
    await Promise.all(
      targets.map(async (target) => {
        try {
          const app = nativeTarget(target.endpoint);
          const outcome = app
            ? await native!.send(app, JSON.parse(payload) as PushPayload, { ttlSeconds: PUSH_TTL_SECONDS })
            : await deps.push!.sender.send(target, payload, { ttlSeconds: PUSH_TTL_SECONDS });
          if (outcome === "sent") result.sent.push++;
          else {
            result.expired++;
            await store.pushDrop(target.endpoint);
          }
        } catch (error) {
          result.failed.push++;
          deps.log?.warn({ userId, err: String(error) }, "notify: push failed");
        }
      }),
    );
  }

  return {
    available,
    publicKey: deps.push?.publicKey ?? null,

    async send(userId, notice, options = {}) {
      const result: SendResult = { status: "off", sent: zero(), failed: zero(), expired: 0 };
      const row = await store.settings(userId);
      if (!row) return result;
      const skip = new Set(options.skip ?? []);
      const wanted = new Set(readSettings(row.json)[notice.kind].filter((c) => available[c] && !skip.has(c)));
      const [devices, chats] = await Promise.all([wanted.has("push") ? store.pushList(userId) : [], wanted.has("telegram") ? store.telegramChats(userId) : []]);
      const targets = reachable(devices);
      const email = wanted.has("email") ? row.email : null;
      if (!targets.length && !chats.length && !email) return result;

      const id = noticeSentId(userId, options.day ?? today(), notice.dedupeKey);
      if (!(await store.claim(id, userId, options.day ?? today(), randomBytes(9).toString("base64url")))) return { ...result, status: "duplicate" };

      const jobs: Promise<unknown>[] = [];
      if (targets.length) jobs.push(pushTo(targets, pushPayload(notice), result, userId));
      if (chats.length) {
        const text = noticeTelegram(notice, deps.publicWebUrl);
        for (const chatId of chats) {
          jobs.push(
            (async () => {
              try {
                for (const part of telegramChunks(text)) await deps.telegram!.sendMessage(chatId, part);
                result.sent.telegram++;
              } catch (error) {
                result.failed.telegram++;
                deps.log?.warn({ userId, err: String(error) }, "notify: telegram failed");
              }
            })(),
          );
        }
      }
      if (email) {
        jobs.push(
          (async () => {
            try {
              await deps.mailer!.send({ to: email, ...noticeEmail(notice, deps.publicWebUrl) });
              result.sent.email++;
            } catch (error) {
              result.failed.email++;
              deps.log?.warn({ userId, err: String(error) }, "notify: email failed");
            }
          })(),
        );
      }
      await Promise.all(jobs);

      if (total(result.sent)) return { ...result, status: "sent" };
      // Nothing got through: let it be tried again.
      await store.release(id);
      return { ...result, status: total(result.failed) ? "failed" : "off" };
    },

    async test(userId) {
      const result: SendResult = { status: "off", sent: zero(), failed: zero(), expired: 0 };
      if (!available.push) return result;
      const targets = reachable(await store.pushList(userId));
      if (!targets.length) return result;
      const payload = pushPayload({ kind: "test", tripId: null, title: "Gadaboo", body: "Notifications are working.", url: "/me", dedupeKey: "test" });
      await pushTo(targets, payload, result, userId);
      return { ...result, status: result.sent.push ? "sent" : result.failed.push ? "failed" : "off" };
    },

    prune: (before) => store.prune(before),
  };
}

/**
 * The notifier as the settings ask: web push with VAPID_PUBLIC_KEY and
 * VAPID_PRIVATE_KEY, Telegram with TELEGRAM_BOT_TOKEN, email with Postmark.
 * Overrides are for tests and for callers that already built a channel.
 */
export function notifierFromConfig(
  config: Config,
  store: NotifyStore,
  overrides: {
    pushSender?: PushSender;
    /** Push to the native app; otherwise as FCM_SERVICE_ACCOUNT says (the no-op sender until FCM sending is wired). */
    nativeSender?: NativePushSender;
    telegram?: TelegramApi | null;
    mailer?: Mailer | null;
    log?: Log;
    today?: () => string;
  } = {},
): Notifier {
  const keys = config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY ? { publicKey: config.VAPID_PUBLIC_KEY, privateKey: config.VAPID_PRIVATE_KEY } : null;
  const subject = config.VAPID_SUBJECT ?? (config.PUBLIC_WEB_URL.startsWith("https://") ? config.PUBLIC_WEB_URL : "https://gadaboo.ca");
  return createNotifier({
    store,
    push: keys ? { sender: overrides.pushSender ?? createWebPushSender({ ...keys, subject }), publicKey: keys.publicKey } : null,
    native: overrides.nativeSender ?? nativePushFromConfig(config, overrides.log && "info" in overrides.log ? (overrides.log as Log & { info(obj: unknown, msg?: string): void }) : undefined),
    telegram:
      overrides.telegram !== undefined ? overrides.telegram : config.TELEGRAM_BOT_TOKEN ? createTelegramApi(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE) : null,
    mailer:
      overrides.mailer !== undefined
        ? overrides.mailer
        : config.POSTMARK_SERVER_TOKEN && config.REMINDERS_FROM_EMAIL
          ? createPostmarkMailer({ token: config.POSTMARK_SERVER_TOKEN, from: config.REMINDERS_FROM_EMAIL, base: config.POSTMARK_API_BASE })
          : null,
    publicWebUrl: config.PUBLIC_WEB_URL,
    ...(overrides.today ? { today: overrides.today } : {}),
    ...(overrides.log ? { log: overrides.log } : {}),
  });
}
