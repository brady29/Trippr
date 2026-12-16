import { ruleHome, ruleStops } from "@gadaboo/contracts";
import { addDays, buildItinerary, buildReminders, digestText, formatMoney, nextToBook, unsent, type PriceDropNotice, type Reminder } from "@gadaboo/rules";
import type { Repositories } from "../../repositories";
import type { ReminderSettings } from "../../repositories/reminders";
import type { FlightPrices } from "../flights/service";
import { buildLedger } from "../ledger";
import { buildRouteView } from "../route-view";
import type { TelegramApi } from "../telegram/api";
import { digestHtml, type Mailer } from "./mailer";

export interface ReminderDeps {
  repos: Repositories;
  flights: FlightPrices;
  /** Null when the bot isn't set up. */
  telegram: TelegramApi | null;
  /** Null when outgoing email isn't set up. */
  mailer: Mailer | null;
  publicWebUrl: string;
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
  failures: number;
}

type Log = { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void };

/** Telegram refuses messages over 4096 characters: split a long digest at line breaks. */
export function telegramChunks(text: string, max = 4000): string[] {
  const parts: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const piece = line.length > max ? line.slice(0, max - 1) + "…" : line;
    if (current && current.length + 1 + piece.length > max) {
      parts.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * The daily job: for each trip, send what hasn't been sent to its linked
 * Telegram chats and to members who asked for email, then remember the keys.
 * Keys are only recorded when at least one message got through, so a failed
 * day is retried tomorrow.
 */
export async function runReminders(deps: ReminderDeps, options: { today: string; dryRun?: boolean; tripId?: string; log: Log }): Promise<RunResult> {
  const { repos } = deps;
  const result: RunResult = { trips: 0, digests: 0, telegramSent: 0, emailsSent: 0, failures: 0 };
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
      const emails = deps.mailer ? found.settings.members.filter((m) => m.digestEmail && m.email) : [];
      if (options.dryRun) {
        options.log.info({ tripId: trip.id, reminders: fresh.map((r) => r.key), chats: chats.length, emails: emails.length }, "would send");
        continue;
      }
      if (!chats.length && !emails.length) continue;
      result.digests++;
      let delivered = 0;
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
      for (const m of emails) {
        try {
          await deps.mailer!.send({ to: m.email!, subject, text, html: digestHtml(text) });
          delivered++;
          result.emailsSent++;
        } catch (error) {
          result.failures++;
          options.log.warn({ tripId: trip.id, member: m.id, err: String(error) }, "reminder: email send failed");
        }
      }
      if (delivered) await repos.reminders.markSent(trip.id, fresh.map((r) => r.key), options.today);
      await repos.reminders.prune(trip.id, addDays(options.today, -120));
    } catch (error) {
      result.failures++;
      options.log.warn({ tripId: trip.id, err: String(error) }, "reminder: trip failed");
    }
  }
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
  return result;
}

/** How long the agent's change sets are kept. */
export const CHANGE_SETS_KEPT_DAYS = 30;
