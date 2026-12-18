import { canUndoInbox, hasRole, type InboxItem, type Me, type Role, type UserInboxResult } from "@gadaboo/contracts";
import type { AppContext } from "../../app";
import { AppError, badRequest, notFound } from "../../errors";
import { nowIso } from "../../ids";
import type { StoredHeldMessage } from "../../repositories/inbox";
import { buildRouteView } from "../route-view";
import type { Mailer } from "../reminders/mailer";
import { isAutomated, recipientsOn, sameEmail, senderVerified, type PersonalRecipient } from "./addresses";
import { htmlToText } from "./links";
import { matchTrip, type TripCandidate } from "./match-trip";
import type { ExtractedItem, ReaderContext, ReaderMessage } from "./reader";
import type { Inbox } from "./service";

/** An email as the inbound webhook hands it over, before anyone knows whose it is. */
export interface InboundMail {
  /** Everyone it was addressed to: the envelope recipient first, then To, Cc and Bcc. */
  recipients: string[];
  from: string | null;
  fromName: string | null;
  subject: string | null;
  text: string;
  html: string | null;
  pdfs: ReaderMessage["pdfs"];
  images: NonNullable<ReaderMessage["images"]>;
  headers: { Name: string; Value: string }[];
}

interface Candidate extends TripCandidate {
  role: Role;
  travellers: number;
  /** The current route's stops, for the reader. */
  stops: ReaderContext["stops"];
}

/** What the personal inbox uses of the app. */
export type PersonalInboxContext = Pick<AppContext, "repos" | "inboxReader" | "log" | "config" | "ai" | "notify">;

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const stack = "font-family:system-ui,sans-serif";

/** A plain-text email as simple HTML: paragraphs, "✓"/"•" lines as a list, and one button-like link. */
function replyHtml(paragraphs: string[], lines: string[], link: { url: string; label: string }): string {
  const list = lines.length ? `<ul style="${stack}">${lines.map((l) => `<li>${escape(l)}</li>`).join("")}</ul>` : "";
  const [first, ...rest] = paragraphs;
  return [
    `<p style="${stack}">${escape(first ?? "")}</p>`,
    list,
    ...rest.map((p) => `<p style="${stack}">${escape(p)}</p>`),
    `<p style="${stack}"><a href="${escape(link.url)}">${escape(link.label)}</a></p>`,
  ].join("");
}

/**
 * Mail to addresses on INBOX_USER_DOMAIN. A trip's own address (handle@…, see tripHandle) goes straight to that trip's
 * inbox, where everyone on the trip can read it; mail from a member, verified, is added straight away and answered
 * with what was added. The rest waits there for an editor.
 *
 * Each person's own address, username@INBOX_USER_DOMAIN, from before trips had their own. Mail to it is read once, matched to one of the person's
 * trips (see matchTrip) and handed to that trip's inbox, which adds it straight away when the person sent it
 * themselves and their mail service vouches for them (SPF or DKIM aligned with the From address). Mail that can't be
 * matched waits here for them to pick the trip. They get an email saying what happened, unless the mail wasn't
 * verifiably theirs (answering a forged From would send Gadaboo's mail to a stranger).
 */
export function createPersonalInbox(ctx: PersonalInboxContext, inbox: Inbox, mailer: Mailer | null) {
  const { repos, config, log } = ctx;
  const web = config.PUBLIC_WEB_URL.replace(/\/$/, "");
  const today = () => nowIso().slice(0, 10);

  /** The trips `userId` can add to, with what the matcher needs: dates and the current route's cities. */
  async function candidates(userId: string): Promise<Candidate[]> {
    const trips = (await repos.trips.listForUser(userId)).filter((t) => hasRole(t.role, "editor") && !t.demo);
    const out = await Promise.all(
      trips.map(async (t): Promise<Candidate> => {
        const routeId = await repos.trips.currentRouteId(t.id);
        const stored = routeId ? await repos.routes.load(routeId) : null;
        const stops = stored ? buildRouteView(stored, "owner").stops : [];
        const end = stops.at(-1)?.depart ?? t.startDate;
        return {
          id: t.id,
          name: t.name,
          start: t.startDate,
          end: end > t.startDate ? end : t.startDate,
          cities: stops.map((s) => s.city.code),
          role: t.role,
          travellers: t.travellers && t.travellers >= 1 ? t.travellers : 1,
          stops: stops.map((s) => ({ code: s.city.code, name: s.city.name, arrive: s.arrive, depart: s.depart })),
        };
      }),
    );
    return out.sort((a, b) => a.start.localeCompare(b.start));
  }

  /** What the reader is told: every city, and the stops of all the trips it might be for. */
  async function readerContext(trips: Candidate[]): Promise<ReaderContext> {
    const cities = await repos.cities.search("", 200);
    return {
      cities: cities.map((c) => ({ code: c.code, name: c.name, countryName: c.countryName })),
      stops: trips.flatMap((t) => t.stops).slice(0, 80),
      // With one trip its traveller count; with several, per-person prices are read for one and rescaled once matched.
      travellers: trips.length === 1 ? trips[0]!.travellers : 1,
      today: today(),
    };
  }

  /** Per-person prices read for `readFor` travellers, for a trip with `travellers`. */
  function rescale(items: ExtractedItem[], readFor: number, travellers: number): ExtractedItem[] {
    if (readFor === travellers) return items;
    return items.map((i) =>
      i.leg?.pricePerPersonCad != null ? { ...i, leg: { ...i.leg, pricePerPersonCad: Math.round(((i.leg.pricePerPersonCad * readFor) / travellers) * 100) / 100 } } : i,
    );
  }

  async function send(to: string, subject: string, text: string, html: string) {
    if (!mailer) return;
    try {
      await mailer.send({ to, subject, text, html });
    } catch (err) {
      log.warn({ err }, "couldn't send the inbox reply");
    }
  }

  /**
   * "Here's what I added": one line per item, and a link to the trip's inbox where each can be undone. `canAdd` is
   * false for a sender who can't add things themselves (a viewer): what was found waits for an editor, not for them.
   */
  async function replyAdded(to: string, trip: { id: string; name: string }, subject: string | null, items: InboxItem[], canAdd = true) {
    const added = items.filter((i) => i.status === "applied");
    const waiting = items.filter((i) => i.status === "pending" || i.status === "failed");
    const lines = [
      ...added.map((i) => `✓ ${i.summary}${i.note ? `: ${i.note}` : ""}`),
      ...waiting
        .filter((i) => i.kind !== "unknown")
        .map((i) => `• ${i.summary}: ${canAdd ? (i.note ?? "waiting for you to accept it") : "waiting for an editor to add it"}`),
    ];
    const url = `${web}/trips/${encodeURIComponent(trip.id)}/inbox`;
    const about = subject ? ` from “${subject}”` : "";
    const heading = added.length
      ? `Added ${added.length === 1 ? "this" : `these ${added.length}`} to ${trip.name}${about}:`
      : lines.length
        ? `Found ${lines.length === 1 ? "this" : "these"} for ${trip.name}${about}, waiting for ${canAdd ? "you" : "an editor"}:`
        : `Nothing to add to ${trip.name} was found${about}.`;
    const undo = added.some((i) => canUndoInbox(i)) ? "Not right? Undo it from the trip's inbox." : "";
    const text = [heading, ...lines, "", undo, url].filter((l, i, all) => l !== "" || all[i - 1] !== "").join("\n");
    const title = added.length ? `Added to ${trip.name}: ${added[0]!.summary}` : `${trip.name}: ${subject ?? "your email"}`;
    await send(to, title.slice(0, 150), text, replyHtml([heading, undo].filter(Boolean), lines, { url, label: `Open ${trip.name}'s inbox` }));
  }

  async function replyHeld(to: string, subject: string | null, items: ExtractedItem[] | null, note: string) {
    const lines = (items ?? []).map((i) => `• ${i.summary}`);
    const url = `${web}/inbox`;
    const heading = `Which trip is ${subject ? `“${subject}”` : "your email"} for?`;
    const text = [heading, ...lines, "", note, url].join("\n");
    await send(to, heading.slice(0, 150), text, replyHtml([heading, note], lines, { url, label: "Pick the trip in Gadaboo" }));
  }

  /**
   * Mail to one trip's address, whichever it was (handle@… or the older +token one). Added straight away when a
   * member sent it and their mail service vouches for them; then they get "here's what I added". Anything else waits
   * in the trip's inbox for an editor, capped per day.
   */
  async function receiveForTrip(trip: { tripId: string; name: string }, mail: InboundMail): Promise<void> {
    const member = mail.from ? await repos.inbox.memberByEmail(trip.tripId, mail.from) : null;
    const verified = senderVerified(mail.headers, mail.from);
    const theirs = member != null && verified;
    if (!theirs) {
      const count = await repos.inbox.countTripInbound(trip.tripId, today());
      const limit = config.INBOX_TRIP_UNVERIFIED_DAILY_LIMIT;
      if (count > limit) {
        log.warn({ tripId: trip.tripId }, "dropped an inbound email: over the trip's daily limit for unverified senders");
        // The first one over leaves a note in the inbox, so the trip knows mail is being skipped (one, not one per email).
        if (count === limit + 1) {
          await repos.inbox.create({
            tripId: trip.tripId,
            messageId: `limit_${today()}`,
            source: "email",
            from: null,
            fromName: "Gadaboo",
            subject: null,
            kind: "unknown",
            status: "failed",
            summary: "Some emails weren't read today",
            suggestion: null,
            stopId: null,
            stopLabel: null,
            note: `More than ${limit} emails came today from addresses that aren't on a member's Gadaboo account, so the rest of today's aren't read. Send from the email on your account, or paste them in here.`,
          });
          ctx.notify(trip.tripId, { kind: "inbox" }, "inbox");
        }
        return;
      }
    }
    const result = await inbox.receive({
      tripId: trip.tripId,
      source: "email",
      from: mail.from,
      fromName: mail.fromName,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      pdfs: mail.pdfs,
      images: mail.images,
      sender: member,
      trusted: verified,
    });
    if (theirs && mail.from && !isAutomated(mail.headers, mail.from)) {
      await replyAdded(mail.from, { id: trip.tripId, name: trip.name }, mail.subject, result, hasRole(member.role, "editor"));
    }
  }

  /**
   * Handles mail to an address on INBOX_USER_DOMAIN: a trip's, or someone's own. False when none of its recipients is
   * one (the caller tries the older +token trip addresses); true once it is dealt with, including when it is dropped
   * (an unknown name, over the daily limit).
   */
  async function receive(mail: InboundMail): Promise<boolean> {
    const all = recipientsOn(mail.recipients, config.INBOX_USER_DOMAIN);
    if (!all.length) return false;
    // Every trip it was sent to gets it (one email to two trips' addresses, say), each read on its own.
    const trips = new Set<string>();
    let personal: PersonalRecipient | null = null;
    for (const to of all) {
      const trip = await repos.inbox.tripByHandle(to.username);
      if (!trip) personal ??= to;
      else if (!trips.has(trip.tripId)) {
        trips.add(trip.tripId);
        await receiveForTrip(trip, mail);
      }
    }
    // A personal address on it too: that person's inbox also gets it (the first such address, as before).
    if (personal) await receivePersonal(personal, mail);
    return true;
  }

  /** Mail to someone's own address: read once, matched to one of their trips, or held for them to pick. */
  async function receivePersonal(to: PersonalRecipient, mail: InboundMail): Promise<void> {
    const owner = await repos.users.byUsername(to.username);
    if (!owner) {
      log.info("inbound email for an unknown username");
      return;
    }
    const fromOwner = sameEmail(mail.from, owner.email);
    const verified = senderVerified(mail.headers, mail.from);
    const theirs = fromOwner && verified;
    if (!theirs && (await repos.inbox.countInbound(owner.id, today())) > config.INBOX_UNVERIFIED_DAILY_LIMIT) {
      log.warn({ userId: owner.id }, "dropped an inbound email: over the daily limit for unverified senders");
      return;
    }
    const answer = theirs && !isAutomated(mail.headers, mail.from) && owner.email ? owner.email : null;

    const text = (mail.text?.trim() || (mail.html ? htmlToText(mail.html) : "")).replace(/\r\n/g, "\n");
    const trips = await candidates(owner.id);
    const rctx = await readerContext(trips);
    let items: ExtractedItem[] | null = null;
    let readError: string | null = null;
    try {
      // Gemini's read counts against the address owner's daily allowance; over it, the trip's inbox tries again later.
      if (ctx.inboxReader.name === "gemini") await ctx.ai.charge({ id: owner.id }, "read");
      items = (await ctx.inboxReader.read({ from: mail.from, subject: mail.subject, text, links: [], pdfs: mail.pdfs, images: mail.images }, rctx)).items;
    } catch (e) {
      // The trip's inbox reads it again (and records the failure) once it's matched.
      readError = e instanceof Error ? e.message : "unknown error";
      log.warn({ err: e }, "inbox reader failed on a personal email");
    }

    const match = matchTrip(trips, items ?? [], to.tag, today());
    const trip = match.tripId ? trips.find((t) => t.id === match.tripId)! : null;
    if (!trip) {
      const note = readError ? `Couldn't read this yet (${readError}). Pick the trip and it will be read again there.` : match.note!;
      await repos.inbox.holdMessage({
        userId: owner.id,
        from: mail.from,
        fromName: mail.fromName,
        subject: mail.subject,
        text: text.slice(0, 60_000),
        items,
        verified: theirs,
        travellers: rctx.travellers,
        note,
      });
      if (answer) await replyHeld(answer, mail.subject, items, note);
      return;
    }

    const member = fromOwner ? { id: owner.id, name: owner.name, role: trip.role } : mail.from ? await repos.inbox.memberByEmail(trip.id, mail.from) : null;
    const result = await inbox.receive({
      tripId: trip.id,
      source: "email",
      from: mail.from,
      fromName: mail.fromName,
      subject: mail.subject,
      text,
      html: mail.html,
      pdfs: mail.pdfs,
      images: mail.images,
      sender: member,
      trusted: verified,
      ...(items ? { read: rescale(items, rctx.travellers, trip.travellers) } : {}),
    });
    if (answer) await replyAdded(answer, trip, mail.subject, result);
  }

  async function list(me: Me): Promise<UserInboxResult> {
    const [messages, trips] = await Promise.all([repos.inbox.heldMessages(me.id), candidates(me.id)]);
    return {
      username: me.username ?? null,
      address: me.username && config.INBOX_USER_DOMAIN ? `${me.username}@${config.INBOX_USER_DOMAIN}` : null,
      messages: messages.map(({ userId: _u, items: _i, text: _t, verified: _v, travellers: _tr, ...m }) => m),
      trips: trips.map((t) => ({ id: t.id, name: t.name, startDate: t.start, endDate: t.end })),
    };
  }

  async function heldOf(userId: string, heldId: string): Promise<StoredHeldMessage> {
    const held = await repos.inbox.heldMessage(heldId);
    if (!held || held.userId !== userId) throw notFound("Message");
    return held;
  }

  /** Adds a held message to one of the person's trips, as them: like pasting it in, so it is added straight away. */
  async function assign(me: Me, heldId: string, tripId: string): Promise<InboxItem[]> {
    const held = await heldOf(me.id, heldId);
    if (held.status !== "waiting") throw badRequest("That message has already been dealt with.");
    const trip = (await candidates(me.id)).find((t) => t.id === tripId);
    if (!trip) throw new AppError(403, "forbidden", "You can only add to a trip you can edit.");
    const items = await inbox.receive({
      tripId,
      source: "email",
      from: held.from,
      fromName: held.fromName,
      subject: held.subject,
      text: held.text ?? "",
      sender: { id: me.id, name: me.name, role: trip.role },
      trusted: true,
      ...(held.items ? { read: rescale(held.items, held.travellers, trip.travellers) } : {}),
    });
    await repos.inbox.updateHeld(heldId, { status: "assigned", tripId, note: `Added to ${trip.name}.` });
    return items;
  }

  async function dismiss(me: Me, heldId: string): Promise<void> {
    const held = await heldOf(me.id, heldId);
    if (held.status === "waiting") await repos.inbox.updateHeld(heldId, { status: "dismissed", tripId: null, note: held.note });
  }

  return { receive, receiveForTrip, list, assign, dismiss };
}

export type PersonalInbox = ReturnType<typeof createPersonalInbox>;
