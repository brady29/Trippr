import { describe, expect, it } from "vitest";
import { base64UrlToBytes, isIos, pushAvailability } from "./push";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const PIXEL = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

describe("push availability", () => {
  it("knows iPhones and iPads (which say they are Macs)", () => {
    expect(isIos(IPHONE)).toBe(true);
    expect(isIos(IPAD, 5)).toBe(true);
    expect(isIos(IPAD, 0)).toBe(false);
    expect(isIos(PIXEL, 5)).toBe(false);
  });

  it("offers the button on iOS only in the Home Screen app", () => {
    expect(pushAvailability({ ios: true, standalone: false, supported: false, permission: null })).toBe("home-screen");
    expect(pushAvailability({ ios: true, standalone: true, supported: true, permission: "default" })).toBe("ready");
    expect(pushAvailability({ ios: false, standalone: false, supported: true, permission: "default" })).toBe("ready");
  });

  it("says when the browser can't, or the member said no", () => {
    expect(pushAvailability({ ios: false, standalone: false, supported: false, permission: null })).toBe("unsupported");
    expect(pushAvailability({ ios: false, standalone: false, supported: true, permission: "denied" })).toBe("blocked");
  });

  it("turns the server's key into bytes", () => {
    expect([...base64UrlToBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
  });
});
