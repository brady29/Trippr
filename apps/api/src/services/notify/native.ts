import type { NativePushKind, PushPayload } from "@gadaboo/contracts";

/**
 * Push to the native app (spec feature 8): a fourth way a notice reaches a member, next to web push, Telegram and
 * email. The app registers its device token with POST /me/push-subscriptions ({kind: "fcm" | "apns", token}), stored
 * like a browser's subscription with its kind.
 *
 * Sending goes through a NativePushSender. Until Firebase credentials exist (FCM_SERVICE_ACCOUNT) the sender is the
 * no-op one: tokens are kept, nothing is sent, and the push channel stays as web push alone. `fcmRequest` builds the
 * HTTP v1 request a real sender makes, so wiring one up is: get an OAuth access token for the service account with the
 * firebase.messaging scope, then fetch `fcmRequest(...)` and read the answer with `fcmOutcome`.
 */

export interface NativePushTarget {
  kind: NativePushKind;
  token: string;
}

export interface NativePushSender {
  /** False for the no-op sender: native tokens are then left out when a notice goes out. */
  readonly enabled: boolean;
  /** Which token kinds this sender can reach (FCM reaches Android, and iPhones whose app registered with Firebase). */
  readonly kinds: readonly NativePushKind[];
  /** "gone": the token is no longer valid and should be forgotten. Throws on other failures. */
  send(target: NativePushTarget, payload: PushPayload, options: { ttlSeconds: number }): Promise<"sent" | "gone">;
}

/** Sends nothing: the sender until FCM credentials are set up. */
export const noNativePush: NativePushSender = {
  enabled: false,
  kinds: [],
  async send() {
    throw new Error("Native push isn't set up");
  },
};

/** "fcm:<token>" back into its kind and token; null for a browser's endpoint. */
export function nativeTarget(endpoint: string): NativePushTarget | null {
  const m = /^(fcm|apns):(.+)$/.exec(endpoint);
  return m ? { kind: m[1] as NativePushKind, token: m[2]! } : null;
}

export interface FcmRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

/** APNs collapse ids can be up to 64 bytes. */
const collapseId = (tag: string) => Buffer.from(tag).subarray(0, 64).toString("utf8").replace(/�+$/, "");

/**
 * The Firebase Cloud Messaging HTTP v1 request for one device:
 * https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages/send
 *
 * The notification shows the title and body; `data` carries what the app needs on a tap (all values strings, as FCM
 * requires). Android collapses by the notice's tag and drops it after `ttlSeconds`; iPhones get the same through the
 * apns headers.
 */
export function fcmRequest(input: { projectId: string; accessToken: string; token: string; payload: PushPayload; ttlSeconds: number; now?: number }): FcmRequest {
  const { projectId, accessToken, token, payload, ttlSeconds } = input;
  if (!/^[a-z0-9-]{4,40}$/.test(projectId)) throw new Error("Bad Firebase project id");
  const now = input.now ?? Date.now();
  const tag = payload.tag || payload.kind;
  const data: Record<string, string> = { kind: payload.kind, url: payload.url, tag };
  if (payload.tripId) data.tripId = payload.tripId;
  const message = {
    token,
    notification: { title: payload.title, body: payload.body },
    data,
    android: {
      ttl: `${Math.max(0, Math.round(ttlSeconds))}s`,
      collapse_key: tag,
      priority: "HIGH",
      notification: { tag, click_action: "OPEN_URL" },
    },
    apns: {
      headers: {
        "apns-expiration": String(Math.floor(now / 1000) + Math.max(0, Math.round(ttlSeconds))),
        "apns-collapse-id": collapseId(tag),
        "apns-priority": "10",
      },
      payload: { aps: { sound: "default", ...(payload.tripId ? { "thread-id": payload.tripId } : {}) } },
    },
  };
  return {
    url: `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ message }),
  };
}

/**
 * What FCM's answer means: "sent", "gone" (the token is unregistered, so forget it), or "retry" (a failure
 * that may pass: quota, server errors, a bad access token). A 400 is "retry" too: it can mean a bad message as well as a bad
 * token, and a good token must not be dropped for a bad message.
 */
export function fcmOutcome(status: number, body: unknown): "sent" | "gone" | "retry" {
  if (status >= 200 && status < 300) return "sent";
  const details = (body as { error?: { status?: string; details?: { errorCode?: string }[] } } | null)?.error;
  const codes = [details?.status, ...(details?.details ?? []).map((d) => d.errorCode)];
  if (status === 404 || codes.includes("UNREGISTERED")) return "gone";
  return "retry";
}

/** The project id from a Firebase service account's JSON key (FCM_SERVICE_ACCOUNT); null when it can't be read. */
export function fcmProjectId(serviceAccountJson: string | undefined): string | null {
  if (!serviceAccountJson) return null;
  try {
    const id = (JSON.parse(serviceAccountJson) as { project_id?: unknown }).project_id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/**
 * The sender the settings ask for. Live FCM sending isn't wired yet (it needs an OAuth token for the service account),
 * so this is the no-op sender either way; FCM_SERVICE_ACCOUNT only gets a log line saying so.
 */
export function nativePushFromConfig(config: { FCM_SERVICE_ACCOUNT?: string }, log?: { info(obj: unknown, msg?: string): void }): NativePushSender {
  const projectId = fcmProjectId(config.FCM_SERVICE_ACCOUNT);
  if (projectId) log?.info({ projectId }, "notify: FCM_SERVICE_ACCOUNT is set, but sending to the native app isn't wired yet; device tokens are kept");
  return noNativePush;
}
