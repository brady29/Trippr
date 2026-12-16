import type { NativePushBody } from "@gadaboo/contracts";

/**
 * The native app (apps/mobile, spec feature 8) is a Capacitor shell that loads gadaboo.ca. Inside it, Capacitor puts
 * `window.Capacitor` on the page with its plugins, so the same web app can use the phone's camera, location, push,
 * share sheet and haptics. Everywhere else these fall back to the browser's own APIs. The web app never bundles
 * Capacitor: it only talks to what the shell injects.
 *
 * Every function takes the window it should look at, so tests can pass a fake one.
 */

/** The slice of a plugin we call: methods returning promises, plus listeners. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Plugin = Record<string, any>;

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: Record<string, Plugin | undefined>;
}

/** What these helpers read from the window. */
export interface NativeEnv {
  Capacitor?: CapacitorGlobal;
  navigator?: Partial<Pick<Navigator, "geolocation" | "share" | "vibrate" | "clipboard" | "canShare">>;
  fetch?: typeof fetch;
}

const win = (): NativeEnv => (typeof window === "undefined" ? {} : (window as unknown as NativeEnv));

/** True inside the iOS or Android app. */
export function isNative(env: NativeEnv = win()): boolean {
  try {
    return Boolean(env.Capacitor?.isNativePlatform?.());
  } catch {
    return false;
  }
}

export function nativePlatform(env: NativeEnv = win()): "ios" | "android" | "web" {
  if (!isNative(env)) return "web";
  const p = env.Capacitor?.getPlatform?.();
  return p === "ios" || p === "android" ? p : "web";
}

/** A plugin the shell installed, or null (in a browser, or an older app without it). */
export function plugin(name: string, env: NativeEnv = win()): Plugin | null {
  return isNative(env) ? (env.Capacitor?.Plugins?.[name] ?? null) : null;
}

// --- camera ------------------------------------------------------------------------------------------------------

/**
 * A photo from the phone's own camera screen (the Camera plugin, which handles HEIC and orientation), as a File. Null
 * in a browser, where the page uses `<input type="file" accept="image/*" capture="environment">` instead; also null
 * when the member backs out.
 */
export async function takePhoto(env: NativeEnv = win()): Promise<File | null> {
  const camera = plugin("Camera", env);
  if (!camera) return null;
  let photo: { webPath?: string; format?: string } | undefined;
  try {
    photo = await camera.getPhoto({ resultType: "uri", source: "CAMERA", quality: 85, width: 2048, correctOrientation: true, saveToGallery: false });
  } catch {
    // Cancelled, or the camera permission was refused.
    return null;
  }
  if (!photo?.webPath) return null;
  const res = await (env.fetch ?? fetch)(photo.webPath);
  const blob = await res.blob();
  const ext = photo.format === "png" ? "png" : "jpg";
  return new File([blob], `photo.${ext}`, { type: blob.type || (ext === "png" ? "image/png" : "image/jpeg") });
}

// --- location ----------------------------------------------------------------------------------------------------

/** About 110 m: enough to put a pin on the right street, not enough to say which building someone is in. */
export const LOCATION_DECIMALS = 3;

export const roundPosition = (lat: number, lon: number, decimals = LOCATION_DECIMALS) => {
  const f = 10 ** decimals;
  return { lat: Math.round(lat * f) / f, lon: Math.round(lon * f) / f };
};

/**
 * Where the phone is, rounded, or null when it isn't allowed or can't tell. Ask only after the member presses
 * something that needs it: this is where the permission prompt appears.
 */
export async function currentPosition(env: NativeEnv = win(), timeoutMs = 10_000): Promise<{ lat: number; lon: number } | null> {
  const geo = plugin("Geolocation", env);
  if (geo) {
    try {
      const pos = await geo.getCurrentPosition({ enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60_000 });
      return pos?.coords ? roundPosition(pos.coords.latitude, pos.coords.longitude) : null;
    } catch {
      return null;
    }
  }
  const web = env.navigator?.geolocation;
  if (!web) return null;
  return new Promise((resolve) => {
    web.getCurrentPosition(
      (pos) => resolve(roundPosition(pos.coords.latitude, pos.coords.longitude)),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60_000 },
    );
  });
}

// --- push --------------------------------------------------------------------------------------------------------

/**
 * Turn on push in the native app: ask (the system prompt appears here, so call it only from the member's press),
 * register with Apple or Google, and hand the device token to `save` (POST /me/push-subscriptions). On Android the
 * token is an FCM token; on iPhone, an APNs token unless the app registers through Firebase.
 */
export async function registerNativePush(save: (body: NativePushBody) => Promise<unknown>, env: NativeEnv = win(), timeoutMs = 15_000): Promise<"on" | "denied" | "unsupported"> {
  const push = plugin("PushNotifications", env);
  if (!push) return "unsupported";
  const asked = await push.requestPermissions();
  if (asked?.receive !== "granted") return "denied";
  const token = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The phone didn't answer. Try again.")), timeoutMs);
    void push.addListener("registration", (t: { value: string }) => {
      clearTimeout(timer);
      resolve(t.value);
    });
    void push.addListener("registrationError", (e: { error?: string }) => {
      clearTimeout(timer);
      reject(new Error(e?.error ?? "Notifications couldn't be turned on."));
    });
    void push.register();
  });
  await save({ kind: nativePlatform(env) === "ios" ? "apns" : "fcm", token });
  return "on";
}

/** Opens the page a tapped native notification points at (its data.url), with `go` (the router). */
export function onNativeNotificationTap(go: (path: string) => void, env: NativeEnv = win()): () => void {
  const push = plugin("PushNotifications", env);
  if (!push) return () => undefined;
  const handle = push.addListener("pushNotificationActionPerformed", (action: { notification?: { data?: { url?: string } } }) => {
    const path = inAppPath(action?.notification?.data?.url);
    if (path) go(path);
  });
  return () => void Promise.resolve(handle).then((h: { remove?: () => void } | undefined) => h?.remove?.());
}

// --- share -------------------------------------------------------------------------------------------------------

/**
 * Share a link with the phone's share sheet: the Share plugin in the app, the Web Share API in a browser, else copy
 * it. Says what happened so the page can show "Link copied".
 */
export async function shareLink(data: { title?: string; text?: string; url: string }, env: NativeEnv = win()): Promise<"shared" | "copied" | "cancelled" | "unsupported"> {
  const share = plugin("Share", env);
  try {
    if (share) {
      await share.share({ ...data, dialogTitle: data.title });
      return "shared";
    }
    if (env.navigator?.share) {
      await env.navigator.share(data);
      return "shared";
    }
  } catch {
    return "cancelled";
  }
  if (env.navigator?.clipboard?.writeText) {
    try {
      await env.navigator.clipboard.writeText(data.url);
      return "copied";
    } catch {
      return "unsupported";
    }
  }
  return "unsupported";
}

/** A gentle tap from the phone (the Haptics plugin, or vibration in a browser that has it). Never fails. */
export async function tap(env: NativeEnv = win()): Promise<void> {
  try {
    const haptics = plugin("Haptics", env);
    if (haptics) await haptics.impact({ style: "LIGHT" });
    else env.navigator?.vibrate?.(10);
  } catch {
    // Nothing to feel; nothing lost.
  }
}

// --- things shared into Gadaboo ----------------------------------------------------------------------------------

const ORIGINS = ["https://gadaboo.ca", "https://www.gadaboo.ca"];

/**
 * A path in this app from a link: "/trips/x" as it is, "https://gadaboo.ca/trips/x" or "ca.gadaboo.app://trips/x"
 * as the path. Anything else (another site) is null, so a notification or deep link can't send the app elsewhere.
 */
export function inAppPath(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  const scheme = /^ca\.gadaboo\.app:\/\/(.*)$/.exec(url);
  if (scheme) return `/${scheme[1]!.replace(/^\/+/, "")}`;
  try {
    const u = new URL(url);
    return ORIGINS.includes(u.origin) ? `${u.pathname}${u.search}${u.hash}` : null;
  } catch {
    return null;
  }
}

/** The /share page for something shared into the app (text, a link, a title), as the web share target sends it. */
export function sharePath(data: { title?: string | null; text?: string | null; url?: string | null }): string {
  const q = new URLSearchParams();
  for (const key of ["title", "text", "url"] as const) {
    const v = data[key]?.trim();
    if (v) q.set(key, v.slice(0, 2000));
  }
  const s = q.toString();
  return s ? `/share?${s}` : "/share";
}

/**
 * In the app, links opened from outside (the share extension and the Android intent filter open
 * ca.gadaboo.app://share?text=...; App Links open https://gadaboo.ca/...) go to that page in the app.
 */
export function onAppLink(go: (path: string) => void, env: NativeEnv = win()): () => void {
  const app = plugin("App", env);
  if (!app) return () => undefined;
  const handle = app.addListener("appUrlOpen", (event: { url?: string }) => {
    const path = inAppPath(event?.url);
    if (path) go(path);
  });
  return () => void Promise.resolve(handle).then((h: { remove?: () => void } | undefined) => h?.remove?.());
}

/** A file the Android app handed over (MainActivity's "gadaboo:shared-files" event), as base64. */
export interface HandedFile {
  type?: string;
  data?: string;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf" };

/** Files shared into the Android app, as Files: at most 3, only photos and PDFs. */
export function handedFiles(detail: unknown): File[] {
  if (!Array.isArray(detail)) return [];
  const out: File[] = [];
  for (const [i, f] of (detail as HandedFile[]).entries()) {
    if (out.length >= 3 || !f || typeof f.data !== "string" || typeof f.type !== "string" || !EXT[f.type]) continue;
    try {
      const raw = atob(f.data);
      const bytes = new Uint8Array(raw.length);
      for (let j = 0; j < raw.length; j++) bytes[j] = raw.charCodeAt(j);
      out.push(new File([bytes], `shared-${i + 1}.${EXT[f.type]}`, { type: f.type }));
    } catch {
      // Not base64: skipped.
    }
  }
  return out;
}

/** Listens for files the Android app hands to the /share page. */
export function onHandedFiles(take: (files: File[]) => void, target: Pick<Window, "addEventListener" | "removeEventListener"> | undefined = typeof window === "undefined" ? undefined : window): () => void {
  if (!target) return () => undefined;
  const listener = (e: Event) => {
    const files = handedFiles((e as CustomEvent).detail);
    if (files.length) take(files);
  };
  target.addEventListener("gadaboo:shared-files", listener);
  return () => target.removeEventListener("gadaboo:shared-files", listener);
}
