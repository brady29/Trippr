import { z } from "zod";

/**
 * Notifications (spec P3): one place to send a member a notice by web push,
 * Telegram or email, with per-member settings for each kind of notice.
 *
 * To add a kind later: add it to NOTICE_KINDS, give it its channels in
 * NOTICE_KIND_CHANNELS and its default in DEFAULT_NOTIFICATION_SETTINGS.
 * Stored settings without it fall back to the default.
 */
export const NOTICE_KINDS = ["chat_mention", "chat_message", "price_drop", "agent_change", "digest", "guide_report", "booking_confirmed"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const NOTICE_CHANNELS = ["push", "telegram", "email"] as const;
export type NoticeChannel = (typeof NOTICE_CHANNELS)[number];

export const noticeKind = z.enum(NOTICE_KINDS);
export const noticeChannel = z.enum(NOTICE_CHANNELS);

/**
 * The channels a member can pick for each kind. The daily digest already goes
 * to the trip's linked Telegram chats, so it isn't offered there again.
 */
export const NOTICE_KIND_CHANNELS: Record<NoticeKind, readonly NoticeChannel[]> = {
  chat_mention: NOTICE_CHANNELS,
  chat_message: NOTICE_CHANNELS,
  price_drop: NOTICE_CHANNELS,
  agent_change: NOTICE_CHANNELS,
  digest: ["push", "email"],
  guide_report: ["push", "email"],
  booking_confirmed: NOTICE_CHANNELS,
};

/** Kinds only Gadaboo's admins get (a public guide was reported); the settings page leaves them out for everyone else. */
export const ADMIN_NOTICE_KINDS: readonly NoticeKind[] = ["guide_report"];

/** Which channels each kind goes to. */
export type NotificationSettings = Record<NoticeKind, NoticeChannel[]>;

/** Mentions and price drops by push, the digest by email, a confirmed booking by push and email, the rest off. */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  chat_mention: ["push"],
  chat_message: [],
  price_drop: ["push"],
  agent_change: [],
  digest: ["email"],
  guide_report: ["push", "email"],
  booking_confirmed: ["push", "email"],
};

const allowed = (kind: NoticeKind, channels: readonly unknown[]): NoticeChannel[] =>
  NOTICE_CHANNELS.filter((c) => channels.includes(c) && NOTICE_KIND_CHANNELS[kind].includes(c));

/**
 * A member's settings: what they stored over the defaults. Unknown kinds and
 * channels (from an older or newer version) are dropped.
 */
export function notificationSettings(stored: unknown): NotificationSettings {
  const saved = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const out = {} as NotificationSettings;
  for (const kind of NOTICE_KINDS) {
    const value = saved[kind];
    out[kind] = Array.isArray(value) ? allowed(kind, value) : [...DEFAULT_NOTIFICATION_SETTINGS[kind]];
  }
  return out;
}

/**
 * The choices to store after a change: what was stored, with the kinds named
 * in the change replaced. Kinds never changed stay unset, so they follow the
 * defaults (and any later change to them).
 */
export function changeNotificationSettings(stored: unknown, change: Partial<Record<NoticeKind, readonly NoticeChannel[]>>): Partial<NotificationSettings> {
  const saved = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const out: Partial<NotificationSettings> = {};
  for (const kind of NOTICE_KINDS) {
    const next = change[kind] ?? saved[kind];
    if (Array.isArray(next)) out[kind] = allowed(kind, next);
  }
  return out;
}

/** PATCH /me/notifications: the channels for each kind named; others stay as they are. */
export const notificationSettingsBody = z.object({
  kinds: z
    .record(noticeKind, z.array(noticeChannel).max(NOTICE_CHANNELS.length))
    .refine((k) => Object.keys(k).length > 0, { message: "Change at least one kind" }),
});
export type NotificationSettingsBody = z.infer<typeof notificationSettingsBody>;

/** POST /me/push-subscriptions: what PushSubscription.toJSON() gives in the browser. */
export const pushSubscriptionBody = z.object({
  endpoint: z
    .string()
    .url()
    .max(1000)
    .refine((u) => u.startsWith("https://"), { message: "Must be an https address" }),
  expirationTime: z.number().nullish(),
  keys: z.object({
    p256dh: z.string().min(16).max(200).regex(/^[A-Za-z0-9_\-+/=]+$/),
    auth: z.string().min(8).max(100).regex(/^[A-Za-z0-9_\-+/=]+$/),
  }),
});
export type PushSubscriptionBody = z.infer<typeof pushSubscriptionBody>;

/**
 * Where push messages go: a browser (web push, VAPID) or the native app (spec feature 8) by Firebase Cloud Messaging
 * on Android, or by Apple's push service on iPhone and iPad.
 */
export const PUSH_KINDS = ["web", "fcm", "apns"] as const;
export type PushKind = (typeof PUSH_KINDS)[number];
export type NativePushKind = Exclude<PushKind, "web">;

/** A device token from the native app's push plugin (FCM tokens run to about 160 characters, APNs tokens are 64 hex). */
const deviceToken = z
  .string()
  .trim()
  .min(20)
  .max(4096)
  .regex(/^[A-Za-z0-9_:\-.]+$/, "A device token");

/** POST /me/push-subscriptions from the native app: its device token. */
export const nativePushBody = z.object({ kind: z.enum(["fcm", "apns"]), token: deviceToken }).strict();
export type NativePushBody = z.infer<typeof nativePushBody>;

/** POST /me/push-subscriptions: a browser's subscription, or the native app's device token. */
export const pushRegisterBody = z.union([nativePushBody, pushSubscriptionBody]);

/** How a native device token is stored, in the place a browser's endpoint goes ("fcm:<token>"). */
export const nativeEndpoint = (kind: NativePushKind, token: string) => `${kind}:${token}`;

/** DELETE /me/push-subscriptions: forget this device (a browser by its endpoint, the native app by its token). */
export const pushUnsubscribeBody = z.union([nativePushBody, z.object({ endpoint: z.string().url().max(1000) })]);

export interface PushPublicKey {
  /** The server's VAPID public key, or null when web push isn't set up here. */
  publicKey: string | null;
}

export interface NotificationsView {
  settings: NotificationSettings;
  /** The channels each kind can use. */
  kindChannels: Record<NoticeKind, readonly NoticeChannel[]>;
  channels: {
    /** devices: how many browsers have notifications turned on. */
    push: { available: boolean; devices: number };
    /** chats: direct chats with the bot this member linked. */
    telegram: { available: boolean; chats: number };
    email: { available: boolean; address: string | null };
  };
}

/** What a push message carries to the service worker. */
export interface PushPayload {
  kind: NoticeKind | "test";
  tripId: string | null;
  title: string;
  body: string;
  /** Where a tap goes: a path in the web app, or a full address. */
  url: string;
  /** Notices with the same tag replace each other on the device. */
  tag: string;
}
