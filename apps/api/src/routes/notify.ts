import {
  changeNotificationSettings,
  nativeEndpoint,
  NOTICE_KIND_CHANNELS,
  notificationSettingsBody,
  pushRegisterBody,
  pushUnsubscribeBody,
  type NotificationsView,
  type PushPublicKey,
} from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { AppError, badRequest } from "../errors";
import { RateLimiter } from "../services/rate-limit";
import { parseStored, readSettings } from "../services/notify/service";

/** Browsers one member can have notifications on in; turning on another drops the oldest. */
const MAX_DEVICES = 10;
/** Test notifications per member per minute. */
const TESTS_PER_MINUTE = 3;

/**
 * Notification settings (spec P3): which channels each kind of notice goes
 * to, and the browsers a member turned web push on in.
 */
export function notifyRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, notices } = ctx;
  const tests = new RateLimiter();
  const pushOff = () => new AppError(503, "unavailable", "Notifications aren't set up on this server yet.");

  async function view(userId: string): Promise<NotificationsView> {
    const [row, devices, chats] = await Promise.all([
      repos.notify.settings(userId),
      notices.available.push ? repos.notify.pushList(userId) : [],
      notices.available.telegram ? repos.notify.telegramChats(userId) : [],
    ]);
    return {
      settings: readSettings(row?.json),
      kindChannels: NOTICE_KIND_CHANNELS,
      channels: {
        push: { available: notices.available.push, devices: devices.length },
        telegram: { available: notices.available.telegram, chats: chats.length },
        email: { available: notices.available.email, address: row?.email ?? null },
      },
    };
  }

  /** The key browsers subscribe with. Anyone may read it. */
  app.get("/push/public-key", async (): Promise<PushPublicKey> => ({ publicKey: notices.publicKey }));

  app.get("/me/notifications", async (req): Promise<NotificationsView> => view(ctx.user(req).id));

  app.patch("/me/notifications", async (req): Promise<NotificationsView> => {
    const user = ctx.user(req);
    const body = ctx.parse(notificationSettingsBody, req.body);
    const row = await repos.notify.settings(user.id);
    await repos.notify.setSettings(user.id, JSON.stringify(changeNotificationSettings(parseStored(row?.json), body.kinds)));
    return view(user.id);
  });

  /**
   * Turn notifications on in this browser (the subscription the browser gave after the member allowed it), or in the
   * native app (its device token, {kind: "fcm" | "apns", token}). Native tokens are kept even before the server can
   * send to them, so the app doesn't have to ask again once it can.
   */
  app.post("/me/push-subscriptions", async (req): Promise<NotificationsView> => {
    const user = ctx.user(req);
    const body = ctx.parse(pushRegisterBody, req.body);
    if ("token" in body) {
      await repos.notify.pushAdd(user.id, { endpoint: nativeEndpoint(body.kind, body.token), p256dh: "", auth: "", kind: body.kind });
    } else {
      if (!notices.publicKey) throw pushOff();
      await repos.notify.pushAdd(user.id, { endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth, kind: "web" });
    }
    const devices = await repos.notify.pushList(user.id);
    for (const old of devices.slice(MAX_DEVICES)) await repos.notify.pushRemove(user.id, old.endpoint);
    return view(user.id);
  });

  /** Turn notifications off in this browser. */
  app.delete("/me/push-subscriptions", async (req): Promise<NotificationsView> => {
    const user = ctx.user(req);
    const body = ctx.parse(pushUnsubscribeBody, req.body);
    await repos.notify.pushRemove(user.id, "token" in body ? nativeEndpoint(body.kind, body.token) : body.endpoint);
    return view(user.id);
  });

  /** A test notification to each browser the member turned notifications on in. */
  app.post("/me/notifications/test", async (req, reply) => {
    const user = ctx.user(req);
    if (!notices.available.push) throw pushOff();
    const wait = tests.take(user.id, TESTS_PER_MINUTE);
    if (wait !== null) {
      reply.header("retry-after", String(wait));
      throw new AppError(429, "rate_limited", `Try again in ${wait} second${wait === 1 ? "" : "s"}.`);
    }
    const result = await notices.test(user.id);
    if (result.status === "off") throw badRequest("Turn on notifications on this device first.");
    return { sent: result.sent.push, failed: result.failed.push, expired: result.expired };
  });
}
