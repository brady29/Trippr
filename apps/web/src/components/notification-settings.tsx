"use client";

import { ADMIN_NOTICE_KINDS, NOTICE_KINDS, type NoticeChannel, type NoticeKind, type NotificationSettingsBody, type NotificationsView, type PushPublicKey } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { isNative, registerNativePush } from "@/lib/native";
import { browserPushAvailability, currentSubscription, subscribe, unsubscribe, type PushAvailability } from "@/lib/push";
import { Switch } from "./reminders-card";
import { useToast } from "./toast";
import { Button } from "./ui";
import { keys } from "@/lib/query-keys";

const KINDS: Record<NoticeKind, { label: string; note: string }> = {
  chat_mention: { label: "Mentions", note: "When someone @mentions you in a trip's chat" },
  chat_message: { label: "Chat messages", note: "Every new message in your trips' chats" },
  price_drop: { label: "Price drops", note: "When a flight or hotel you watch gets cheaper" },
  agent_change: { label: "Plan changes", note: "When the agent changes a trip for someone else" },
  digest: { label: "Daily reminders", note: "The digest of what's coming up on your trips" },
  guide_report: { label: "Reported guides", note: "When someone reports a public guide (admins only)" },
  booking_confirmed: { label: "Bookings", note: "When something you booked in Gadaboo is confirmed or cancelled" },
};

const CHANNELS: Record<NoticeChannel, string> = { push: "Push", telegram: "Telegram", email: "Email" };

const KEY = keys.notifications;

/**
 * Notifications: turn them on for this browser (the permission prompt only
 * appears after the press), and pick where each kind of notice goes.
 */
export function NotificationSettings() {
  const { status, me } = useAuth();
  const ready = status === "signedIn";
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<NotificationsView>("/me/notifications"), enabled: ready });
  const key = useQuery({ queryKey: keys.pushKey, queryFn: () => api<PushPublicKey>("/push/public-key"), staleTime: Infinity });
  // What the browser can do and whether it is subscribed are only known in the browser.
  const [availability, setAvailability] = useState<PushAvailability | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  // In the iOS or Android app (feature 8), push goes through the phone's own notifications instead of web push.
  const [native, setNative] = useState(false);
  useEffect(() => {
    setNative(isNative());
    setAvailability(browserPushAvailability());
    void currentSubscription()
      .then((s) => setSubscribed(Boolean(s)))
      .catch(() => setSubscribed(false));
  }, []);

  const fail = (e: unknown) => toast(e instanceof Error ? e.message : "That didn't work", "error");
  const save = useMutation({
    mutationFn: (body: NotificationSettingsBody) => api<NotificationsView>("/me/notifications", { method: "PATCH", body }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: fail,
  });
  const turnOn = useMutation({
    mutationFn: async () => {
      if (!key.data?.publicKey) throw new Error("Notifications aren't set up on this server yet.");
      const sub = await subscribe(key.data.publicKey);
      return api<NotificationsView>("/me/push-subscriptions", { method: "POST", body: sub });
    },
    onSuccess: (data) => {
      qc.setQueryData(KEY, data);
      setSubscribed(true);
      toast("Notifications are on for this device", "ok");
    },
    onError: (e) => {
      setAvailability(browserPushAvailability());
      fail(e);
    },
  });
  const turnOnNative = useMutation({
    mutationFn: async () => {
      let view: NotificationsView | null = null;
      const outcome = await registerNativePush(async (body) => {
        view = await api<NotificationsView>("/me/push-subscriptions", { method: "POST", body });
      });
      if (outcome === "denied") throw new Error("Notifications are off for Gadaboo. You can allow them in the phone's Settings.");
      if (outcome === "unsupported") throw new Error("This version of the app can't show notifications. Update it from the store.");
      return view;
    },
    onSuccess: (data) => {
      if (data) qc.setQueryData(KEY, data);
      setSubscribed(true);
      toast("Notifications are on for this phone", "ok");
    },
    onError: fail,
  });
  const turnOff = useMutation({
    mutationFn: unsubscribe,
    onSuccess: () => {
      setSubscribed(false);
      void qc.invalidateQueries({ queryKey: KEY });
      toast("Notifications are off for this device", "ok");
    },
    onError: fail,
  });
  const test = useMutation({
    mutationFn: () => api<{ sent: number; failed: number }>("/me/notifications/test", { method: "POST" }),
    onSuccess: (r) => toast(r.sent ? `Sent to ${r.sent} device${r.sent === 1 ? "" : "s"}` : "It didn't go through. Try again in a minute.", r.sent ? "ok" : "error"),
    onError: fail,
  });

  const view = q.data;
  if (!view) return null;
  const demo = Boolean(me?.isDemo);
  const channels = (["push", "telegram", "email"] as const).filter((c) => view.channels[c].available);

  return (
    <section className="ticket p-4 sm:p-5" aria-labelledby="notifications-heading" data-testid="notification-settings">
      <h2 id="notifications-heading" className="mb-3 text-sm font-semibold">
        Notifications
      </h2>

      <div className="mb-4 rounded-xl bg-paper p-3 text-sm" data-testid="push-device">
        <div className="mb-1 font-medium">This device</div>
        {native ? (
          subscribed ? (
            <p className="text-xs text-ink-soft">On for this phone.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto text-xs text-ink-soft">Get a notification on this phone for the things you pick below.</p>
              <Button size="sm" variant="primary" onClick={() => turnOnNative.mutate()} disabled={turnOnNative.isPending || demo} data-testid="push-turn-on-native">
                Turn on notifications
              </Button>
            </div>
          )
        ) : !key.data?.publicKey ? (
          <p className="text-xs text-ink-soft">Push notifications aren&apos;t set up on this server yet.</p>
        ) : availability === "home-screen" ? (
          <p className="text-xs text-ink-soft">On iPhone and iPad, add Gadaboo to your Home Screen first (Share, then Add to Home Screen), and open it from there.</p>
        ) : availability === "unsupported" ? (
          <p className="text-xs text-ink-soft">This browser can&apos;t show notifications.</p>
        ) : availability === "blocked" ? (
          <p className="text-xs text-ink-soft">Notifications are blocked for Gadaboo. You can allow them in this browser&apos;s site settings.</p>
        ) : subscribed ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto text-xs text-ink-soft">On for this device.</p>
            <Button size="sm" onClick={() => test.mutate()} disabled={test.isPending || demo} data-testid="push-test">
              Send a test
            </Button>
            <Button size="sm" variant="ghost" onClick={() => turnOff.mutate()} disabled={turnOff.isPending || demo}>
              Turn off
            </Button>
          </div>
        ) : availability === "ready" ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto text-xs text-ink-soft">Get a notification on this device for the things you pick below.</p>
            <Button size="sm" variant="primary" onClick={() => turnOn.mutate()} disabled={turnOn.isPending || demo} data-testid="push-turn-on">
              Turn on notifications
            </Button>
          </div>
        ) : null}
        {view.channels.push.devices > (subscribed ? 1 : 0) ? (
          <p className="mt-1 text-xs text-ink-faint">
            On for {view.channels.push.devices} device{view.channels.push.devices === 1 ? "" : "s"} in all.
          </p>
        ) : null}
      </div>

      {channels.length ? (
        <table className="w-full text-sm" data-testid="notification-kinds">
          <thead>
            <tr className="text-left text-xs text-ink-faint">
              <th className="pb-2 font-normal">
                <span className="sr-only">Notice</span>
              </th>
              {channels.map((c) => (
                <th key={c} className="w-20 pb-2 text-center font-normal">
                  {CHANNELS[c]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {NOTICE_KINDS.filter((kind) => !ADMIN_NOTICE_KINDS.includes(kind)).map((kind) => (
              <tr key={kind} className="border-t border-line">
                <td className="py-2 pr-2">
                  <div className="font-medium">{KINDS[kind].label}</div>
                  <div className="text-xs text-ink-soft">{KINDS[kind].note}</div>
                </td>
                {channels.map((c) => (
                  <td key={c} className="py-2 text-center">
                    {view.kindChannels[kind].includes(c) ? (
                      <span className="inline-flex">
                        <Switch
                          label={`${KINDS[kind].label} by ${CHANNELS[c].toLowerCase()}`}
                          on={view.settings[kind].includes(c)}
                          disabled={save.isPending || demo}
                          onChange={(on) => {
                            const next = on ? [...view.settings[kind], c] : view.settings[kind].filter((x) => x !== c);
                            save.mutate({ kinds: { [kind]: next } });
                          }}
                          testId={`notify-${kind}-${c}`}
                        />
                      </span>
                    ) : (
                      <span className="text-xs text-ink-faint" aria-label="Not offered">
                        -
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-ink-soft">No way to send notifications is set up on this server yet.</p>
      )}

      <ul className="mt-3 space-y-1 text-xs text-ink-soft">
        {view.channels.telegram.available && !view.channels.telegram.chats ? <li>Telegram goes to your own chat with the bot. Link one from a trip&apos;s Inbox.</li> : null}
        {view.channels.email.available ? <li>{view.channels.email.address ? `Email goes to ${view.channels.email.address}.` : "Add an email to your account to get email."}</li> : null}
        {view.channels.email.available ? <li>Daily reminders by email also need Email me turned on in each trip&apos;s reminders.</li> : null}
      </ul>
    </section>
  );
}
