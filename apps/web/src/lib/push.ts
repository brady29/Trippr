import type { PushSubscriptionBody } from "@gadaboo/contracts";
import { api } from "./api";

/**
 * Whether this browser can get push notifications from Gadaboo:
 * - ready: it can, once the member presses the button and allows it
 * - home-screen: iPhone and iPad allow it only in the app added to the Home Screen
 * - blocked: the member said no, so only the browser's settings can undo it
 * - unsupported: no web push in this browser
 */
export type PushAvailability = "ready" | "home-screen" | "blocked" | "unsupported";

/** iPhone, iPod and iPad (an iPad says it is a Mac, but has a touch screen). */
export function isIos(userAgent: string, maxTouchPoints = 0): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

export function pushAvailability(env: { ios: boolean; standalone: boolean; supported: boolean; permission: NotificationPermission | null }): PushAvailability {
  // iOS 16.4 and later have web push in Home Screen apps only. Safari in a tab has none of it, so this comes first.
  if (env.ios && !env.standalone) return "home-screen";
  if (!env.supported) return "unsupported";
  if (env.permission === "denied") return "blocked";
  return "ready";
}

/** The browser's own answer; call only in the browser. */
export function browserPushAvailability(): PushAvailability {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  return pushAvailability({
    ios: isIos(navigator.userAgent, navigator.maxTouchPoints),
    standalone,
    supported,
    permission: "Notification" in window ? Notification.permission : null,
  });
}

/** A VAPID public key (base64url) as the bytes PushManager.subscribe wants. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

/** This browser's push subscription, if notifications are on here. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/**
 * Ask the browser (this is where its permission prompt appears, so call it
 * only from the member's press) and subscribe with the server's key.
 */
export async function subscribe(publicKey: string): Promise<PushSubscriptionBody> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? "Notifications are blocked for Gadaboo in this browser's settings." : "Notifications weren't turned on.");
  const reg = (await registration()) ?? (await navigator.serviceWorker.register("/sw.js"));
  await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) }));
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error("This browser gave an incomplete subscription.");
  return { endpoint: json.endpoint, expirationTime: json.expirationTime ?? null, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } };
}

/**
 * Turn notifications off in this browser: tell the API (while still signed in)
 * and unsubscribe. Even if the API can't be reached, the push service then
 * answers "gone" and the API forgets the subscription the next time it sends.
 */
export async function unsubscribe(): Promise<void> {
  const sub = await currentSubscription().catch(() => null);
  if (!sub) return;
  await api("/me/push-subscriptions", { method: "DELETE", body: { endpoint: sub.endpoint }, signal: AbortSignal.timeout(3000) }).catch(() => undefined);
  await sub.unsubscribe().catch(() => false);
}
