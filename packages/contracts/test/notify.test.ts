import { describe, expect, it } from "vitest";
import { changeNotificationSettings, DEFAULT_NOTIFICATION_SETTINGS, notificationSettings, notificationSettingsBody, pushSubscriptionBody } from "../src";

describe("notification settings", () => {
  it("defaults to mentions and price drops by push, the digest by email, bookings by push and email, the rest off", () => {
    expect(notificationSettings(undefined)).toEqual({ chat_mention: ["push"], chat_message: [], price_drop: ["push"], agent_change: [], digest: ["email"], guide_report: ["push", "email"], booking_confirmed: ["push", "email"] });
    expect(notificationSettings("not an object")).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
  });

  it("keeps stored choices, fills in the rest, and drops what it doesn't know", () => {
    const s = notificationSettings({ chat_message: ["email", "push", "email"], digest: ["telegram", "push"], old_kind: ["push"], price_drop: "push" });
    expect(s.chat_message).toEqual(["push", "email"]);
    expect(s.digest).toEqual(["push"]);
    expect(s.price_drop).toEqual(["push"]);
    expect(s).not.toHaveProperty("old_kind");
  });

  it("stores only the kinds someone changed, so the others follow the defaults", () => {
    const first = changeNotificationSettings({}, { chat_message: ["push"] });
    expect(first).toEqual({ chat_message: ["push"] });
    const second = changeNotificationSettings(first, { chat_mention: [] });
    expect(second).toEqual({ chat_message: ["push"], chat_mention: [] });
    expect(notificationSettings(second).chat_mention).toEqual([]);
  });

  it("checks the request bodies", () => {
    expect(notificationSettingsBody.safeParse({ kinds: { digest: ["email"] } }).success).toBe(true);
    expect(notificationSettingsBody.safeParse({ kinds: {} }).success).toBe(false);
    expect(notificationSettingsBody.safeParse({ kinds: { digest: ["fax"] } }).success).toBe(false);
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4", auth: "tBHItJI5svbpez7K" } };
    expect(pushSubscriptionBody.safeParse(sub).success).toBe(true);
    expect(pushSubscriptionBody.safeParse({ ...sub, endpoint: "http://fcm.googleapis.com/x" }).success).toBe(false);
  });
});
