"use client";

import type { ReminderSettingsBody, RemindersView } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "./toast";
import { keys } from "@/lib/query-keys";

/** An on-off switch, as on the reminders card and the notification settings. */
export function Switch({ on, onChange, label, disabled, testId }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      data-testid={testId}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-ok" : "bg-paper-2 ring-1 ring-line"}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full shadow transition-all ${on ? "left-[1.375rem] bg-white" : "left-0.5 bg-ink-faint"}`} />
    </button>
  );
}

/**
 * The daily digest: what today's would say, and where it goes (the trip's
 * Telegram chats, and email for those who ask). A quiet day sends nothing.
 */
export function RemindersCard({ tripId }: { tripId: string }) {
  const ready = useAuth().status === "signedIn";
  const qc = useQueryClient();
  const toast = useToast();
  const key = keys.reminders(tripId);
  const q = useQuery({ queryKey: key, queryFn: () => api<RemindersView>(`/trips/${tripId}/reminders`), enabled: ready });
  const save = useMutation({
    mutationFn: (body: ReminderSettingsBody) => api<RemindersView>(`/trips/${tripId}/reminders`, { method: "PUT", body }),
    onSuccess: (data) => qc.setQueryData(key, data),
    onError: (e) => toast(e instanceof Error ? e.message : "I couldn't save that", "error"),
  });
  const r = q.data;
  if (!r) return null;
  return (
    <section className="ticket p-4 sm:p-5" aria-labelledby="reminders-heading" data-testid="reminders-card">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="reminders-heading" className="text-sm font-semibold">
          Daily reminders
        </h2>
        <span className="text-xs text-ink-soft">Cancellation deadlines, the countdown, fare drops and settling up</span>
      </div>
      <div className="space-y-3 text-sm">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <div className="font-medium">Group chat on Telegram</div>
            <div className="text-xs text-ink-soft">
              {!r.telegram.available ? (
                "Not available yet: my Telegram bot isn't connected."
              ) : r.telegram.chats ? (
                `Goes to ${r.telegram.chats} linked chat${r.telegram.chats === 1 ? "" : "s"}.`
              ) : (
                <>
                  {/* The switch can be on with nowhere to send to: say that nothing goes out until a chat is linked. */}
                  {r.telegram.enabled ? "Nothing is sent yet: no chat is linked. " : "No chat linked yet. "}
                  <Link className="underline" href={`/trips/${tripId}/inbox`}>Link one from the Inbox</Link>.
                </>
              )}
            </div>
          </div>
          <Switch
            label="Send reminders to the group chat"
            on={r.telegram.enabled && r.telegram.available}
            disabled={!r.telegram.available || !r.telegram.canChange || save.isPending}
            onChange={(on) => save.mutate({ telegram: on })}
            testId="reminders-telegram"
          />
        </div>
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <div className="font-medium">Email me</div>
            <div className="text-xs text-ink-soft">
              {!r.email.available ? "Not available yet: I can't send email from here." : r.email.address ? `To ${r.email.address}.` : "Add an email to your account to get these."}
            </div>
          </div>
          <Switch
            label="Email me the daily reminders"
            on={r.email.enabled && r.email.available}
            disabled={!r.email.available || !r.email.address || save.isPending}
            onChange={(on) => save.mutate({ email: on })}
            testId="reminders-email"
          />
        </div>
        <div className="rounded-xl bg-paper p-3" data-testid="reminders-today">
          <div className="mb-1 text-xs text-ink-faint">Today</div>
          {r.reminders.length === 0 ? (
            <p className="text-xs text-ink-soft">Nothing to nudge about today, so I won&apos;t send anything.</p>
          ) : (
            <ul className="space-y-2">
              {r.reminders.map((m) => (
                <li key={m.key}>
                  <div className="font-medium">
                    {m.title} {m.sent ? <span className="text-xs font-normal text-ink-faint">· sent</span> : null}
                  </div>
                  {m.lines.map((line, i) => (
                    <div key={i} className="text-xs text-ink-soft">
                      {line}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
