import { sendNotification, WebPushError } from "web-push";

/** Where one browser's push messages go, as it subscribed. */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Sends one web push message. "gone" means the push service no longer knows
 * the subscription (404 or 410), so it should be forgotten; any other failure
 * throws. Tests pass a fake.
 */
export interface PushSender {
  send(target: PushTarget, payload: string, options: { ttlSeconds: number }): Promise<"sent" | "gone">;
}

/** Web push with the server's VAPID keys (the web-push package does the encryption and signing). */
export function createWebPushSender(vapid: { publicKey: string; privateKey: string; subject: string }): PushSender {
  return {
    async send(target, payload, { ttlSeconds }) {
      try {
        await sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, payload, {
          vapidDetails: vapid,
          TTL: ttlSeconds,
          timeout: 10_000,
        });
        return "sent";
      } catch (error) {
        if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) return "gone";
        throw error instanceof WebPushError ? new Error(`Push service answered ${error.statusCode}`) : error;
      }
    },
  };
}
