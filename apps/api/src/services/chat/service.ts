import {
  hasRole,
  mentionsIn,
  type AssistantChangeCard,
  type AssistantProposal,
  type ChangeSetLive,
  type ChatAbout,
  type ChatAttachment,
  type ChatMessage,
  type ChatPage,
  type ChatPerson,
  type ChatRef,
  type ChatUnread,
  type Member,
  type Role,
} from "@gadaboo/contracts";
import type { AppContext } from "../../app";
import type { AuthUser } from "../../auth";
import { AppError, badRequest, forbidden, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import type { MessageProps } from "../../repositories/chat";
import { telegramChunks } from "../notify/text";
import type { TelegramApi } from "../telegram/api";
import { saveTripImage } from "../uploads";

/**
 * Trip chat (feature 7): messages, @mentions that notify, #references, photos, read markers, small lines for
 * activity comments and the agent's changes, and the copy to a linked Telegram group ("Mirror chat"). @gadaboo's
 * answers are written through `add` and `change` by the chat agent (agent.ts). Everything is off unless CHAT=on.
 */

export interface ChatDeps {
  /** The bot's API, for "Mirror chat"; null when the bot isn't set up. */
  telegram: TelegramApi | null;
}

interface Card {
  proposals?: AssistantProposal[];
  changes?: AssistantChangeCard[];
}

function parse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** A stored message as members see it; names are the members' names now (or as written, for people who left). */
export function toMessage(p: MessageProps, names: ReadonlyMap<string, string>): ChatMessage {
  const deleted = Boolean(p.deletedAt);
  const card = parse<Card>(p.cardJson, {});
  const person = (id: string | null | undefined, stored: string | null | undefined): ChatPerson | null =>
    id ? { id, name: names.get(id) ?? stored ?? "A former member" } : null;
  return {
    id: p.id,
    tripId: p.tripId,
    kind: (p.kind as ChatMessage["kind"]) ?? "member",
    text: deleted ? "" : (p.text ?? ""),
    createdAt: p.createdAt,
    editedAt: p.editedAt ?? null,
    deletedAt: p.deletedAt ?? null,
    author: person(p.authorId, p.authorName),
    telegramName: p.telegramName ?? null,
    refs: deleted ? [] : parse<ChatRef[]>(p.refsJson, []),
    attachments: deleted ? [] : parse<ChatAttachment[]>(p.attachmentsJson, []),
    mentions: parse<string[]>(p.mentionsJson, []),
    askedBy: person(p.askedById, p.askedByName),
    proposals: deleted ? [] : (card.proposals ?? []),
    changes: deleted ? [] : (card.changes ?? []),
    about: parse<ChatAbout | null>(p.aboutJson, null),
    streaming: p.streaming === true,
    error: p.error ?? null,
  };
}

/** What can be written when a message is made; the rest has defaults. */
export type NewMessage = Pick<MessageProps, "tripId" | "kind"> & Partial<Omit<MessageProps, "tripId" | "kind" | "createdAt">>;

/** What trip chat uses of the app. */
export type ChatContext = Pick<AppContext, "repos" | "config" | "notify" | "log" | "notices" | "guards" | "files">;

export function createChat(ctx: ChatContext, deps: ChatDeps) {
  const { repos, config } = ctx;
  const enabled = config.CHAT === "on";
  const repo = repos.chat;

  const members = (tripId: string) => repos.trips.members(tripId);
  const namesOf = (list: Member[]) => new Map(list.map((m) => [m.id, m.name]));
  const nameIn = (list: Member[], user: AuthUser) => list.find((m) => m.id === user.id)?.name ?? user.name ?? "A member";

  function need() {
    if (!enabled) throw notFound("Trip chat");
  }

  // Work started after a reply goes out (notices, the Telegram mirror, change lines). Each part catches its own
  // errors; the promises are kept so tests (and shutdown) can wait for them.
  const pending = new Set<Promise<unknown>>();
  function track<T>(work: Promise<T>): Promise<T> {
    const job = work.finally(() => pending.delete(job));
    pending.add(job);
    return work;
  }

  /** Change cards as they stand now: one undone since (from History, or its Undo) shows as undone. */
  async function withStates(messages: ChatMessage[]): Promise<ChatMessage[]> {
    const ids = messages.flatMap((m) => m.changes.map((c) => c.changeSetId));
    if (!ids.length) return messages;
    const undone = await repos.changeSets.undoneAt(ids);
    return messages.map((m) =>
      m.changes.length
        ? { ...m, changes: m.changes.map((c) => (undone.get(c.changeSetId) ? { ...c, status: "undone" as const, undoneAt: undone.get(c.changeSetId)! } : c)) }
        : m,
    );
  }

  /** Writes a new message and tells everyone on the trip. */
  async function add(input: NewMessage, by: string): Promise<ChatMessage> {
    const props: MessageProps = {
      refsJson: "[]",
      attachmentsJson: "[]",
      mentionsJson: "[]",
      streaming: false,
      ...input,
      text: input.text ?? "",
      id: input.id ?? newId("msg"),
      createdAt: nowIso(),
    };
    const stored = await repo.create(props);
    if (!stored) throw notFound("Trip");
    const message = toMessage(stored, namesOf(await members(input.tripId)));
    ctx.notify(input.tripId, { kind: "chat", action: "new", message }, by);
    return message;
  }

  /** Changes a message and tells everyone on the trip. `live: false` keeps it quiet (a streamed answer's own pace). */
  async function change(id: string, props: Partial<MessageProps>, by: string, options: { live?: boolean } = {}): Promise<ChatMessage> {
    const stored = await repo.update(id, props);
    if (!stored) throw notFound("Message");
    const [message] = await withStates([toMessage(stored, namesOf(await members(stored.tripId)))]);
    if (options.live !== false) ctx.notify(stored.tripId, { kind: "chat", action: "update", message: message! }, by);
    return message!;
  }

  /** Sends a line to each linked Telegram group with "Mirror chat" on. Never throws. */
  function mirror(tripId: string, line: string): Promise<void> {
    return track(mirrorNow(tripId, line));
  }

  async function mirrorNow(tripId: string, line: string) {
    if (!deps.telegram || !enabled) return;
    try {
      const chats = await repos.telegram.mirrored(tripId);
      for (const chatId of chats) {
        for (const part of telegramChunks(line)) {
          await deps.telegram.sendMessage(chatId, part).catch((err: unknown) => ctx.log.warn({ err: String(err) }, "chat: telegram mirror failed"));
        }
      }
    } catch (err) {
      ctx.log.warn({ err }, "chat: telegram mirror failed");
    }
  }

  /** Notices: a mention to each member named, and "new message" to the others who asked for them. */
  function tell(message: ChatMessage, from: string): Promise<void> {
    return track(tellNow(message, from));
  }

  async function tellNow(message: ChatMessage, from: string) {
    try {
      const trip = await repos.trips.get(message.tripId);
      const tripName = trip?.name ?? "your trip";
      const list = await members(message.tripId);
      const body = clip(message.text || (message.attachments.length ? "Sent a photo." : ""), 300);
      const url = `/trips/${message.tripId}/chat`;
      const mentioned = new Set(message.mentions);
      await Promise.all(
        list
          .filter((m) => m.id !== message.author?.id)
          .map((m) =>
            ctx.notices.send(
              m.id,
              mentioned.has(m.id)
                ? { kind: "chat_mention", tripId: message.tripId, title: `${from} mentioned you in ${tripName}`, body, url, dedupeKey: `chat_mention:${message.id}` }
                : { kind: "chat_message", tripId: message.tripId, title: `${from} in ${tripName}`, body, url, dedupeKey: `chat_message:${message.id}` },
            ),
          ),
      );
    } catch (err) {
      ctx.log.warn({ err }, "chat: notices failed");
    }
  }

  async function changeLineNow(tripId: string, live: ChangeSetLive, by: string) {
    try {
      await add({ tripId, kind: "system", text: `Gadaboo changed the plan for ${live.actorName}: ${live.summary}`, aboutJson: JSON.stringify({ kind: "change", changeSetId: live.changeSetId }) }, by);
    } catch (err) {
      ctx.log.warn({ err }, "chat: change line failed");
    }
  }

  /** The references that really are in this trip and visible to the member; the rest are dropped. */
  async function checkRefs(user: AuthUser, tripId: string, refs: ChatRef[]): Promise<ChatRef[]> {
    const out: ChatRef[] = [];
    for (const ref of refs.slice(0, 10)) {
      try {
        const found =
          ref.kind === "stop"
            ? await ctx.guards.stop(user, ref.id, "viewer")
            : ref.kind === "activity"
              ? await ctx.guards.activity(user, ref.id, "viewer")
              : ref.kind === "leg"
                ? await ctx.guards.leg(user, ref.id, "viewer")
                : await ctx.guards.hotel(user, ref.id, "viewer");
        if (found.tripId === tripId && !out.some((r) => r.kind === ref.kind && r.id === ref.id)) out.push(ref);
      } catch {
        // Not in this trip, or gone: no chip.
      }
    }
    return out;
  }

  /** A message's suggestion card, changed by `update`, written back on top of whatever is stored now. */
  async function updateCard(id: string, by: string, update: (card: Card) => Card): Promise<ChatMessage> {
    const latest = await repo.get(id, by);
    if (!latest) throw notFound("Message");
    return change(id, { cardJson: JSON.stringify(update(parse<Card>(latest.message.cardJson, {}))) }, by);
  }

  return {
    enabled,
    add,
    change,
    mirror,
    toMessage,

    async list(user: AuthUser, tripId: string, role: Role, query: { before?: string; limit: number }, agent: boolean): Promise<ChatPage> {
      need();
      const list = await members(tripId);
      const names = namesOf(list);
      const photos = Boolean(ctx.files);
      const canApply = !user.isDemo && hasRole(role, "editor");
      // The public demo never sees the group's chat.
      if (user.isDemo) return { messages: [], hasMore: false, unread: 0, readUpTo: null, agent: false, photos: false, members: [], canApply: false };
      let before: { at: string; id: string } | null = null;
      if (query.before) {
        const found = await repo.get(query.before, user.id);
        if (!found || found.tripId !== tripId) throw notFound("Message");
        before = { at: found.message.createdAt, id: found.message.id };
      }
      const rows = await repo.page(tripId, before, query.limit + 1);
      const messages = await withStates(
        rows
          .slice(0, query.limit)
          .reverse()
          .map((r) => toMessage(r, names)),
      );
      const { readUpTo, unread } = await repo.unread(tripId, user.id);
      return { messages, hasMore: rows.length > query.limit, unread, readUpTo, agent, photos, members: list.map((m) => ({ id: m.id, name: m.name })), canApply };
    },

    /** The last `n` messages, oldest first, for @gadaboo to read. */
    async recent(tripId: string, n: number): Promise<ChatMessage[]> {
      const names = namesOf(await members(tripId));
      return (await repo.page(tripId, null, n)).reverse().map((r) => toMessage(r, names));
    },

    async get(user: AuthUser, id: string): Promise<{ message: ChatMessage; tripId: string; role: Role | null }> {
      need();
      const found = await repo.get(id, user.id);
      // Not a member: the same 404 as a message that doesn't exist.
      if (!found || !found.role) throw notFound("Message");
      const [message] = await withStates([toMessage(found.message, namesOf(await members(found.tripId)))]);
      return { message: message!, tripId: found.tripId, role: found.role };
    },

    /** A member's message, with its photos kept for the trip; mentions notify. */
    async post(user: AuthUser, tripId: string, input: { text: string; refs: ChatRef[]; images: Buffer[] }): Promise<ChatMessage> {
      need();
      const text = input.text.trim();
      if (!text && !input.images.length) throw badRequest("Write a message, or add a photo.");
      if (input.images.length && !ctx.files) throw new AppError(503, "unavailable", "Photos can't be kept on this server yet.");
      const list = await members(tripId);
      const name = nameIn(list, user);
      const refs = await checkRefs(user, tripId, input.refs);
      const attachments: ChatAttachment[] = [];
      for (const bytes of input.images) attachments.push({ fileId: (await saveTripImage(ctx.files!, { tripId, by: user.id, bytes })).id });
      const message = await add(
        {
          tripId,
          kind: "member",
          text,
          authorId: user.id,
          authorName: name,
          refsJson: JSON.stringify(refs),
          attachmentsJson: JSON.stringify(attachments),
          mentionsJson: JSON.stringify(mentionsIn(text, list).filter((id) => id !== user.id)),
        },
        user.id,
      );
      void tell(message, name);
      const photos = attachments.length ? ` (${attachments.length === 1 ? "a photo" : `${attachments.length} photos`} in Gadaboo)` : "";
      void mirror(tripId, `${name}: ${text}${photos}`.trim());
      return message;
    },

    /** Authors edit their own messages. */
    async edit(user: AuthUser, id: string, text: string): Promise<ChatMessage> {
      need();
      const found = await repo.get(id, user.id);
      if (!found || !found.role) throw notFound("Message");
      const m = found.message;
      if (m.kind !== "member" || m.authorId !== user.id) throw forbidden("You can only edit your own messages.");
      if (m.deletedAt) throw badRequest("That message was deleted.");
      const list = await members(found.tripId);
      return change(id, { text, editedAt: nowIso(), mentionsJson: JSON.stringify(mentionsIn(text, list).filter((x) => x !== user.id)) }, user.id);
    },

    /** Authors delete their own messages, and the owner any. It stays in place as "Message deleted". */
    async remove(user: AuthUser, id: string): Promise<ChatMessage> {
      need();
      const found = await repo.get(id, user.id);
      if (!found || !found.role) throw notFound("Message");
      const m = found.message;
      const mine = Boolean(m.authorId) && m.authorId === user.id && m.kind === "member";
      if (!mine && found.role !== "owner") throw forbidden("You can only delete your own messages.");
      if (m.deletedAt) return toMessage(m, namesOf(await members(found.tripId)));
      for (const a of parse<ChatAttachment[]>(m.attachmentsJson, [])) {
        await ctx.files?.remove(a.fileId).catch((err: unknown) => ctx.log.warn({ err }, "chat: removing a photo failed"));
      }
      return change(id, { deletedAt: nowIso(), text: "", refsJson: "[]", attachmentsJson: "[]", cardJson: null, streaming: false }, user.id);
    },

    async markRead(user: AuthUser, tripId: string) {
      need();
      const readUpTo = (await repo.markRead(tripId, user.id, nowIso())) ?? nowIso();
      return { readUpTo, unread: (await repo.unread(tripId, user.id)).unread };
    },

    async unread(user: AuthUser, tripId: string): Promise<ChatUnread> {
      if (!enabled || user.isDemo) return { enabled: false, unread: 0 };
      return { enabled: true, unread: (await repo.unread(tripId, user.id)).unread };
    },

    /** "Sam commented on Hot pot": each new activity comment, as a small line. */
    async commentLine(user: AuthUser, tripId: string, activityId: string, comment: string) {
      if (!enabled) return;
      try {
        const activity = await repos.activities.get(tripId, user.id, activityId);
        if (!activity) return;
        const list = await members(tripId);
        await add(
          {
            tripId,
            kind: "system",
            text: `commented on ${activity.title}: "${clip(comment, 140)}"`,
            authorId: user.id,
            authorName: nameIn(list, user),
            refsJson: JSON.stringify([{ kind: "activity", id: activityId, label: clip(activity.title, 120) }]),
            aboutJson: JSON.stringify({ kind: "comment", activityId }),
          },
          user.id,
        );
      } catch (err) {
        ctx.log.warn({ err }, "chat: comment line failed");
      }
    },

    /** "Gadaboo changed the plan for Sam: …": changes made through the agent panel (chat's own show as cards). */
    changeLine(tripId: string, live: ChangeSetLive, by: string): Promise<void> {
      if (!enabled || live.undone || live.via === "chat") return Promise.resolve();
      return track(changeLineNow(tripId, live, by));
    },

    /** Waits for every notice, mirrored line and change line started so far. */
    async idle() {
      while (pending.size) await Promise.all([...pending]);
    },

    /** A message from the linked Telegram group that mentioned the bot ("Mirror chat"). Not copied back. */
    async fromTelegram(tripId: string, senderName: string, text: string): Promise<ChatMessage | null> {
      if (!enabled || !text.trim()) return null;
      const list = await members(tripId);
      const message = await add(
        { tripId, kind: "member", text: clip(text.trim(), 2000), telegramName: clip(senderName, 80), mentionsJson: JSON.stringify(mentionsIn(text, list)) },
        "telegram",
      );
      void tell(message, `${senderName} on Telegram`);
      return message;
    },

    /**
     * Applies (or dismisses) a suggestion card in the chat, as `user`, an editor. `run` makes the change. Open
     * suggestions made against the same route version move on to the new one, as they would in the agent panel.
     */
    async decide(user: AuthUser, id: string, proposalId: string, run: (p: AssistantProposal, tripId: string) => Promise<AssistantProposal>): Promise<ChatMessage> {
      need();
      const found = await repo.get(id, user.id);
      if (!found || !found.role) throw notFound("Message");
      if (user.isDemo || !hasRole(found.role, "editor")) throw forbidden("Only editors and owners can apply suggested changes.");
      const proposal = parse<Card>(found.message.cardJson, {}).proposals?.find((p) => p.id === proposalId);
      if (!proposal) throw notFound("Suggestion");
      if (proposal.status !== "open" && proposal.status !== "stale") return toMessage(found.message, namesOf(await members(found.tripId)));
      const next = await run(proposal, found.tripId);
      let version: number | null = null;
      if (next.status === "applied" && next.routeId) version = (await repos.routes.load(next.routeId))?.route.version ?? null;
      return updateCard(id, user.id, (card) => ({
        ...card,
        proposals: (card.proposals ?? []).map((p) => {
          if (p.id === proposalId) return p.status === "open" || p.status === "stale" ? next : p;
          if (version !== null && p.status === "open" && p.routeId === proposal.routeId && p.version === proposal.version) return { ...p, version };
          return p;
        }),
      }));
    },
  };
}

export type Chat = ReturnType<typeof createChat>;
