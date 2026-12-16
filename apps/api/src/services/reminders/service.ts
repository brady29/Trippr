import { ruleHome, ruleStops } from "@gadaboo/contracts";
import { addDays, buildItinerary, buildReminders, digestText, formatMoney, nextToBook, unsent, type PriceDropNotice, type Reminder } from "@gadaboo/rules";
import type { Repositories } from "../../repositories";
import type { ReminderSettings } from "../../repositories/reminders";
import type { FlightPrices } from "../flights/service";
import { buildLedger } from "../ledger";
import { buildRouteView } from "../route-view";
import { createNotifier, type Notifier } from "../notify/service";
import { telegramChunks } from "../notify/text";
import type { TelegramApi } from "../telegram/api";
import { digestHtml, type Mailer } from "./mailer";
import { deleteStaleGuests } from "../guests/service";
import type { FileStore } from "../uploads";

export interface ReminderDeps {
  repos: Repositories;
  flights: FlightPrices;
  /** Null when the bot isn't set up. */
  telegram: TelegramApi | null;
  /** Null when outgoing email isn't set up. */
  mailer: Mailer | null;
  publicWebUrl: string;
  /**
   * Sends each member's copy of the digest (the "digest" kind: email by default, push if they turn it on).
   * Built from repos, mailer and publicWebUrl (no push) when not given.
   */
  notify?: Notifier;
  /** Where trips' files are kept, so a deleted guest's trips lose their photos too. */
  files?: Pick<FileStore, "removeTrip"> | null;
}

export interface TripReminders {
  settings: ReminderSettings;
  reminders: Reminder[];
  sentKeys: Set<string>;
}

/** Everything that would be worth a nudge for one trip today, sent or not. */
export async function tripReminders(deps: ReminderDeps, tripId: string, today: string): Promise<TripReminders | null> {
  const { repos } = deps;
  const settings = await repos.reminders.settings(tripId);
  if (!settings) return null;
  const sentKeys = await repos.reminders.sentKeys(tripId);
  const routeId = await repos.calendar.currentRouteId(tripId);
  const stored = routeId ? await repos.routes.load(routeId) : null;
  if (!stored) return { settings, reminders: [], sentKeys };
  const view = buildRouteView(stored, "owner");

  const fares = await deps.flights.tripSummary(view).catch(() => null);
  const priceDrops: PriceDropNotice[] = (fares?.notices ?? []).flatMap((n) =>
    n.drop ? [{ legId: n.legId, cityName: n.cityName, departDate: n.departDate, pct: n.drop.pct, priceCad: n.drop.priceCad, previousLowCad: n.drop.previousLowCad, snapshotDate: n.drop.snapshotDate, priceDate: n.drop.priceDate ?? null }] : [],
  );
  const toBook = nextToBook({
    startDate: view.trip.startDate,
    stops: ruleStops(view.stops).map((r) => ({ ...r, arriveMode: r.view.arriveMode })),
    home: ruleHome(view),
    today,
    fareVerdicts: fares?.enabled ? Object.fromEntries(fares.items.map((i) => [i.stopId, i.verdict])) : {},
  });

  // Money still owed, in words, for after the trip.
  const [ledgerSettings, expenses, members] = await Promise.all([repos.expenses.settings(tripId), repos.expenses.list(tripId), repos.trips.members(tripId)]);
  let settleUp: string[] = [];
  if (ledgerSettings && expenses.length) {
    const people = [...members.map((m) => ({ id: m.id, name: m.name, kind: "member" as const })), ...ledgerSettings.guests];
    const ledger = buildLedger(tripId, ledgerSettings.currency, people, expenses, false);
    const name = new Map(ledger.people.map((p) => [p.id, p.name]));
    settleUp = ledger.settleUp.map((t) => `${name.get(t.from)} pays ${name.get(t.to)} ${formatMoney(t.cents, ledger.currency)}`);
  }

  const days = buildItinerary(view.stops).days;
  // Unfinished to-dos with a due date, and who still has to do them.
  const memberName = new Map(members.map((m) => [m.id, m.name]));
  const todos = (await repos.todos.list(tripId)).flatMap((t) => {
    if (!t.due) return [];
    const waitingOn =
      t.scope === "each" ? members.filter((m) => !t.doneBy.includes(m.id)).map((m) => m.name) : t.done ? null : [t.assignee ? (memberName.get(t.assignee) ?? "someone") : "anyone"];
    return waitingOn && waitingOn.length ? [{ id: t.id, title: t.title, due: t.due, waitingOn }] : [];
  });
  const reminders = buildReminders({ today, startDate: view.trip.startDate, endDate: view.checks.returnDate, nextToBook: toBook, priceDrops, settleUp, days, todos });
  return { settings, reminders, sentKeys };
}

export interface RunResult {
  trips: number;
  digests: number;
  telegramSent: number;
  emailsSent: number;
  /** Members' devices the digest reached by web push. */
  pushSent: number;
  failures: number;
  /** Unclaimed guests deleted after 30 days away (spec feature 2). */
  guestsDeleted: number;
}

type Log = { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void };

/** Telegram refuses messages over 4096 characters (now shared with notifications). */
export { telegramChunks };

/**
 * The daily job: for each trip, send what hasn't been sent to its linked
 * Telegram chats and to members who asked for email, then remember the keys.
 * Each member's copy goes through notify as the "digest" kind: email needs the
 * trip's opt-in and the member's setting (on by default), push only the
 * setting (off by default). Keys are only recorded when at least one message
 * got through, so a failed day is retried tomorrow.
 */
export async function runReminders(deps: ReminderDeps, options: { today: string; dryRun?: boolean; tripId?: string; log: Log }): Promise<RunResult> {
  const { repos } = deps;
  const result: RunResult = { trips: 0, digests: 0, telegramSent: 0, emailsSent: 0, pushSent: 0, failures: 0, guestsDeleted: 0 };
  const notify = deps.notify ?? createNotifier({ store: repos.notify, push: null, telegram: null, mailer: deps.mailer, publicWebUrl: deps.publicWebUrl, log: options.log });
  const trips = options.tripId ? [{ id: options.tripId, name: "" }] : await repos.reminders.trips();
  for (const trip of trips) {
    result.trips++;
    try {
      const found = await tripReminders(deps, trip.id, options.today);
      if (!found) continue;
      const fresh = unsent(found.reminders, found.sentKeys);
      if (!fresh.length) continue;
      const text = digestText(found.settings.tripName, fresh, `${deps.publicWebUrl.replace(/\/$/, "")}/trips/${trip.id}`);
      const chats = deps.telegram && found.settings.telegram ? await repos.telegram.list(trip.id) : [];
      const emails = notify.available.email ? found.settings.members.filter((m) => m.digestEmail && m.email) : [];
      // With web push on, any member may have turned the digest on for their devices.
      const members = notify.available.push ? found.settings.members : emails;
      if (options.dryRun) {
        options.log.info({ tripId: trip.id, reminders: fresh.map((r) => r.key), chats: chats.length, emails: emails.length }, "would send");
        continue;
      }
      if (!chats.length && !members.length) continue;
      let delivered = 0;
      let reached = chats.length + emails.length;
      for (const chat of chats) {
        try {
          for (const part of telegramChunks(text)) await deps.telegram!.sendMessage(chat.chatId, part);
          delivered++;
          result.telegramSent++;
        } catch (error) {
          result.failures++;
          options.log.warn({ tripId: trip.id, chat: chat.chatId, err: String(error) }, "reminder: telegram send failed");
        }
      }
      const subject = `${found.settings.tripName}: ${fresh[0]!.title}${fresh.length > 1 ? ` and ${fresh.length - 1} more` : ""}`;
      for (const m of members) {
        const sent = await notify.send(
          m.id,
          {
            kind: "digest",
            tripId: trip.id,
            title: subject,
            body: fresh.map((r) => r.title).join("\n"),
            url: `/trips/${trip.id}`,
            dedupeKey: `digest:${trip.id}:${fresh.map((r) => r.key).join(",")}`,
            email: { subject, text, html: digestHtml(text) },
          },
          { skip: m.digestEmail ? [] : ["email"], day: options.today },
        );
        delivered += sent.sent.email + sent.sent.push;
        result.emailsSent += sent.sent.email;
        result.pushSent += sent.sent.push;
        if (sent.sent.push && !(m.digestEmail && m.email)) reached++;
        const failed = sent.failed.email + sent.failed.push;
        if (failed) {
          result.failures += failed;
          options.log.warn({ tripId: trip.id, member: m.id }, "reminder: digest send failed");
        }
      }
      if (reached) result.digests++;
      if (delivered) await repos.reminders.markSent(trip.id, fresh.map((r) => r.key), options.today);
      await repos.reminders.prune(trip.id, addDays(options.today, -120));
    } catch (error) {
      result.failures++;
      options.log.warn({ tripId: trip.id, err: String(error) }, "reminder: trip failed");
    }
  }
  if (!options.dryRun) await notify.prune(addDays(options.today, -7)).catch((error) => options.log.warn({ err: String(error) }, "reminder: notice prune failed"));
  // The agent's change sets are kept for undo and the History sheet for 30 days.
  if (!options.dryRun && !options.tripId) {
    try {
      const deleted = await repos.changeSets.prune(addDays(options.today, -CHANGE_SETS_KEPT_DAYS));
      if (deleted) options.log.info({ deleted }, "reminders: old change sets deleted");
    } catch (error) {
      result.failures++;
      options.log.warn({ err: String(error) }, "reminders: couldn't delete old change sets");
    }
  }
  // Guests who never signed up are deleted 30 days after their last visit, with the trips only they were on.
  if (!options.tripId) {
    result.guestsDeleted = await deleteStaleGuests(repos, new Date(`${options.today}T00:00:00Z`), options.log, { dryRun: options.dryRun, files: deps.files ?? null }).catch((error) => {
      options.log.warn({ err: String(error) }, "reminder: guest cleanup failed");
      return 0;
    });
  }
  return result;
}

/** How long the agent's change sets are kept. */
export const CHANGE_SETS_KEPT_DAYS = 30;
