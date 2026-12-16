import { describe, expect, it, vi } from "vitest";
import { currentPosition, handedFiles, inAppPath, onHandedFiles, isNative, nativePlatform, onAppLink, onNativeNotificationTap, plugin, registerNativePush, roundPosition, sharePath, shareLink, takePhoto, tap, type NativeEnv } from "./native";

/** A window as the Capacitor shell leaves it, with these plugins. */
const app = (platform: "ios" | "android", plugins: Record<string, Record<string, unknown>>, extra: Partial<NativeEnv> = {}): NativeEnv =>
  ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => platform, Plugins: plugins }, ...extra }) as NativeEnv;

describe("detecting the app", () => {
  it("is native only inside the Capacitor shell", () => {
    expect(isNative({})).toBe(false);
    expect(isNative({ Capacitor: { isNativePlatform: () => false } })).toBe(false);
    expect(isNative(app("ios", {}))).toBe(true);
    expect(nativePlatform(app("android", {}))).toBe("android");
    expect(nativePlatform({})).toBe("web");
  });

  it("finds plugins only in the app", () => {
    const camera = { getPhoto: vi.fn() };
    expect(plugin("Camera", app("ios", { Camera: camera }))).toBe(camera);
    expect(plugin("Camera", { Capacitor: { isNativePlatform: () => false, Plugins: { Camera: camera } } })).toBeNull();
    expect(plugin("Share", app("ios", {}))).toBeNull();
  });
});

describe("takePhoto", () => {
  it("uses the native camera and gives a File", async () => {
    const getPhoto = vi.fn(async () => ({ webPath: "capacitor://localhost/_capacitor_file_/p.jpeg", format: "jpeg" }));
    const fetchImpl = vi.fn(async () => new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" })));
    const file = await takePhoto(app("ios", { Camera: { getPhoto } }, { fetch: fetchImpl as unknown as typeof fetch }));
    expect(file).toBeInstanceOf(File);
    expect(file!.name).toBe("photo.jpg");
    expect(file!.type).toBe("image/jpeg");
    expect(getPhoto).toHaveBeenCalledWith(expect.objectContaining({ source: "CAMERA", resultType: "uri", saveToGallery: false }));
  });

  it("is null in a browser (the page uses its file input) and when cancelled", async () => {
    expect(await takePhoto({})).toBeNull();
    const getPhoto = vi.fn(async () => {
      throw new Error("User cancelled photos app");
    });
    expect(await takePhoto(app("android", { Camera: { getPhoto } }))).toBeNull();
  });
});

describe("currentPosition", () => {
  it("rounds what the native plugin says", async () => {
    const getCurrentPosition = vi.fn(async () => ({ coords: { latitude: 30.657412, longitude: 104.065723 } }));
    expect(await currentPosition(app("android", { Geolocation: { getCurrentPosition } }))).toEqual({ lat: 30.657, lon: 104.066 });
  });

  it("falls back to the browser, and is null when refused", async () => {
    const ok = { getCurrentPosition: (yes: PositionCallback) => yes({ coords: { latitude: 1.23456, longitude: 103.98765 } } as GeolocationPosition) };
    expect(await currentPosition({ navigator: { geolocation: ok as unknown as Geolocation } })).toEqual({ lat: 1.235, lon: 103.988 });
    const no = { getCurrentPosition: (_yes: PositionCallback, fail: PositionErrorCallback) => fail({ code: 1 } as GeolocationPositionError) };
    expect(await currentPosition({ navigator: { geolocation: no as unknown as Geolocation } })).toBeNull();
    expect(await currentPosition({})).toBeNull();
    const refused = vi.fn(async () => {
      throw new Error("denied");
    });
    expect(await currentPosition(app("ios", { Geolocation: { getCurrentPosition: refused } }))).toBeNull();
  });

  it("rounds to about 110 m", () => {
    expect(roundPosition(-33.86882, 151.20929)).toEqual({ lat: -33.869, lon: 151.209 });
  });
});

describe("registerNativePush", () => {
  function pushPlugin(answer: "granted" | "denied", token = "a".repeat(64)) {
    const listeners: Record<string, (x: unknown) => void> = {};
    return {
      requestPermissions: vi.fn(async () => ({ receive: answer })),
      addListener: vi.fn((name: string, fn: (x: unknown) => void) => {
        listeners[name] = fn;
        return Promise.resolve({ remove: () => undefined });
      }),
      register: vi.fn(async () => listeners.registration?.({ value: token })),
    };
  }

  it("asks, registers and saves the token with its kind", async () => {
    const save = vi.fn(async () => undefined);
    expect(await registerNativePush(save, app("ios", { PushNotifications: pushPlugin("granted") }))).toBe("on");
    expect(save).toHaveBeenCalledWith({ kind: "apns", token: "a".repeat(64) });
    const android = vi.fn(async () => undefined);
    await registerNativePush(android, app("android", { PushNotifications: pushPlugin("granted", "fcm-token-1234567890abcdef") }));
    expect(android).toHaveBeenCalledWith({ kind: "fcm", token: "fcm-token-1234567890abcdef" });
  });

  it("stops when refused, and in a browser", async () => {
    const save = vi.fn();
    const p = pushPlugin("denied");
    expect(await registerNativePush(save, app("ios", { PushNotifications: p }))).toBe("denied");
    expect(p.register).not.toHaveBeenCalled();
    expect(await registerNativePush(save, {})).toBe("unsupported");
    expect(save).not.toHaveBeenCalled();
  });

  it("opens the page a tapped notification points at, and nowhere else", () => {
    let tapped: (x: unknown) => void = () => undefined;
    const push = { addListener: vi.fn((_n: string, fn: (x: unknown) => void) => ((tapped = fn), Promise.resolve({ remove: vi.fn() }))) };
    const go = vi.fn();
    onNativeNotificationTap(go, app("android", { PushNotifications: push }));
    tapped({ notification: { data: { url: "/trips/t1/chat" } } });
    tapped({ notification: { data: { url: "https://evil.example/x" } } });
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith("/trips/t1/chat");
  });
});

describe("shareLink and tap", () => {
  const link = { title: "Our trip", url: "https://gadaboo.ca/t/abc" };

  it("uses the native share sheet, then the browser's, then the clipboard", async () => {
    const share = vi.fn(async () => undefined);
    expect(await shareLink(link, app("ios", { Share: { share } }))).toBe("shared");
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: link.url }));
    const webShare = vi.fn(async () => undefined);
    expect(await shareLink(link, { navigator: { share: webShare } })).toBe("shared");
    const writeText = vi.fn(async () => undefined);
    expect(await shareLink(link, { navigator: { clipboard: { writeText } as unknown as Clipboard } })).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(link.url);
    expect(await shareLink(link, {})).toBe("unsupported");
  });

  it("says cancelled when the member backs out", async () => {
    const webShare = vi.fn(async () => {
      throw new DOMException("Share canceled", "AbortError");
    });
    expect(await shareLink(link, { navigator: { share: webShare } })).toBe("cancelled");
  });

  it("taps with haptics in the app, vibration in a browser, and never throws", async () => {
    const impact = vi.fn(async () => undefined);
    await tap(app("ios", { Haptics: { impact } }));
    expect(impact).toHaveBeenCalledWith({ style: "LIGHT" });
    const vibrate = vi.fn(() => true);
    await tap({ navigator: { vibrate } });
    expect(vibrate).toHaveBeenCalledWith(10);
    await expect(tap(app("ios", { Haptics: { impact: () => Promise.reject(new Error("no")) } }))).resolves.toBeUndefined();
  });
});

describe("links into the app", () => {
  it("keeps paths in Gadaboo only", () => {
    expect(inAppPath("/trips/t1")).toBe("/trips/t1");
    expect(inAppPath("https://gadaboo.ca/share?text=hi")).toBe("/share?text=hi");
    expect(inAppPath("ca.gadaboo.app://share?url=https%3A%2F%2Fx.com")).toBe("/share?url=https%3A%2F%2Fx.com");
    expect(inAppPath("//evil.example/x")).toBeNull();
    expect(inAppPath("https://evil.example/x")).toBeNull();
    expect(inAppPath("javascript:alert(1)")).toBeNull();
    expect(inAppPath(null)).toBeNull();
  });

  it("builds the share page's address", () => {
    expect(sharePath({ title: " Hot pot ", text: "", url: "https://vm.tiktok.com/abc/" })).toBe("/share?title=Hot+pot&url=https%3A%2F%2Fvm.tiktok.com%2Fabc%2F");
    expect(sharePath({})).toBe("/share");
  });

  it("follows app links opened from outside", () => {
    let open: (x: unknown) => void = () => undefined;
    const App = { addListener: vi.fn((_n: string, fn: (x: unknown) => void) => ((open = fn), Promise.resolve({ remove: vi.fn() }))) };
    const go = vi.fn();
    const stop = onAppLink(go, app("android", { App }));
    open({ url: "ca.gadaboo.app://share?text=Shibuya%20Sky" });
    expect(go).toHaveBeenCalledWith("/share?text=Shibuya%20Sky");
    stop();
    expect(onAppLink(go, {})).toBeTypeOf("function");
  });
});

describe("files handed over by the Android app", () => {
  it("turns base64 photos and PDFs into Files, and skips the rest", () => {
    const files = handedFiles([
      { type: "image/jpeg", data: btoa("abc") },
      { type: "text/html", data: btoa("<b>") },
      { type: "application/pdf", data: "%%%not base64" },
      { type: "application/pdf", data: btoa("%PDF") },
    ]);
    expect(files.map((f) => [f.name, f.type, f.size])).toEqual([
      ["shared-1.jpg", "image/jpeg", 3],
      ["shared-4.pdf", "application/pdf", 4],
    ]);
    expect(handedFiles("nope")).toEqual([]);
  });

  it("listens for the app's event", () => {
    const target = new EventTarget();
    const take = vi.fn();
    const stop = onHandedFiles(take, target as unknown as Window);
    target.dispatchEvent(new CustomEvent("gadaboo:shared-files", { detail: [{ type: "image/png", data: btoa("x") }] }));
    expect(take).toHaveBeenCalledTimes(1);
    stop();
    target.dispatchEvent(new CustomEvent("gadaboo:shared-files", { detail: [{ type: "image/png", data: btoa("x") }] }));
    expect(take).toHaveBeenCalledTimes(1);
  });
});
