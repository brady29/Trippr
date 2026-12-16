import {
  chatEditBody,
  chatPageQuery,
  chatPostBody,
  chatRef,
  chatSuggestBody,
  hasRole,
  mentionsAgent,
  type ChatMessage,
  type ChatPage,
  type ChatProposalResult,
  type ChatReadResult,
  type ChatTranscript,
  type ChatUnread,
} from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { AppError, badRequest, forbidden, notFound } from "../errors";
import { newId } from "../ids";
import { createAssistant } from "../services/assistant/service";
import type { AssistantModel } from "../services/assistant/model";
import { createChatAgent } from "../services/chat/agent";
import { groupTaste as defaultGroupTaste, type GroupTaste } from "../services/chat/group-taste";
import type { Chat } from "../services/chat/service";
import { multipartScope, readUploads, uploadBodyLimit, UPLOAD_RULES } from "../services/uploads";
import { assistantModelFor } from "./assistant";

const idParams = z.object({ id: z.string().min(1) });
const proposalParams = z.object({ id: z.string().min(1), proposalId: z.string().min(1) });
const chatParams = z.object({ id: z.string().min(1), chatId: z.string().min(1).max(40) });
const mirrorBody = z.object({ on: z.boolean() });

/** JSON messages keep a small body limit; only multipart may carry photos. */
const JSON_LIMIT = 64 * 1024;

export interface ChatRouteOptions {
  chat: Chat;
  /** The agent's model (tests pass a scripted one). */
  model?: AssistantModel;
  /** Everyone's taste for @gadaboo (feature 6 plugs in here). */
  groupTaste?: GroupTaste;
}

/**
 * Trip chat (feature 7). Everything answers 404 unless CHAT=on, except GET /trips/:id/chat/unread, which says
 * whether chat is on so the web knows to show the tab.
 */
export function chatRoutes(app: FastifyInstance, ctx: AppContext, options: ChatRouteOptions) {
  const { guards } = ctx;
  const { chat } = options;
  const model = assistantModelFor(ctx, options.model);
  const assistant = createAssistant(ctx, model);
  const agent = createChatAgent(ctx, { assistant, chat, groupTaste: options.groupTaste ?? defaultGroupTaste });
  // Tests wait for @gadaboo to finish writing.
  app.decorate("chatAgentIdle", agent.idle);
  app.addHook("onClose", agent.idle);

  const need = () => {
    if (!chat.enabled) throw notFound("Trip chat");
  };

  app.get("/trips/:id/chat/unread", async (req): Promise<ChatUnread> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    return chat.unread(user, id);
  });

  app.get("/trips/:id/chat", async (req): Promise<ChatPage> => {
    const user = ctx.user(req);
    need();
    const { id } = ctx.parse(idParams, req.params);
    const query = ctx.parse(chatPageQuery, req.query);
    const { role } = await guards.trip(user, id, "viewer");
    return chat.list(user, id, role, query, assistant.enabled);
  });

  /**
   * A message, as JSON ({text, refs}) or multipart (text, refs as JSON, up to 4 photos). Viewers can post. A
   * message with @gadaboo also starts the agent, which answers in a message of its own.
   */
  multipartScope(app, (scope) => {
    scope.post(
      "/trips/:id/chat",
      {
        bodyLimit: uploadBodyLimit(UPLOAD_RULES.chat),
        onRequest: async (req) => {
          const multipart = String(req.headers["content-type"] ?? "").toLowerCase().startsWith("multipart/");
          if (!multipart && Number(req.headers["content-length"] ?? 0) > JSON_LIMIT) throw new AppError(413, "bad_request", "That message is too long.");
        },
      },
      async (req, reply): Promise<ChatMessage> => {
        const user = ctx.user(req);
        need();
        const { id } = ctx.parse(idParams, req.params);
        const { role } = await guards.trip(user, id, "viewer");
        let body: z.output<typeof chatPostBody>;
        let images: Buffer[] = [];
        if (req.isMultipart()) {
          const { files, fields } = await readUploads(req, UPLOAD_RULES.chat);
          let refs: unknown = [];
          try {
            refs = fields.refs ? JSON.parse(fields.refs) : [];
          } catch {
            throw badRequest("Invalid request");
          }
          body = ctx.parse(chatPostBody, { text: fields.text ?? "", refs: z.array(chatRef).max(10).catch([]).parse(refs) });
          images = files.map((f) => f.bytes);
        } else {
          body = ctx.parse(chatPostBody, req.body);
        }
        const message = await chat.post(user, id, { text: body.text, refs: body.refs, images });
        if (assistant.enabled && mentionsAgent(message.text)) {
          const asker = message.author?.name ?? user.name ?? "A member";
          agent.start(user, id, role, message, asker);
        }
        reply.status(201);
        return message;
      },
    );

    /** A voice clip, written out for the member to check before sending it as a message (feature 15 in chat). */
    scope.post("/trips/:id/chat/transcribe", { bodyLimit: uploadBodyLimit(UPLOAD_RULES.chatVoice) }, async (req): Promise<ChatTranscript> => {
      const user = ctx.user(req);
      need();
      const { id } = ctx.parse(idParams, req.params);
      await guards.trip(user, id, "viewer");
      if (!assistant.enabled) throw new AppError(503, "unavailable", "Voice messages need the trip assistant, which is turned off here.");
      if (!req.isMultipart()) throw badRequest("Send the voice clip as a file.");
      const { files } = await readUploads(req, UPLOAD_RULES.chatVoice);
      const clip = files[0];
      if (!clip) throw badRequest("Send the voice clip as a file.");
      await ctx.ai.charge(user, "agent");
      const controller = new AbortController();
      req.raw.on("close", () => controller.abort());
      const text = await ctx.ai.run(user, "agent", () => assistant.transcribe({ mimeType: clip.mimeType, data: clip.bytes.toString("base64") }, controller.signal));
      if (!text) throw new AppError(422, "bad_request", assistant.nothingHeard);
      return { text };
    });
  });

  app.patch("/messages/:id", async (req): Promise<ChatMessage> => {
    const user = ctx.user(req);
    need();
    const { id } = ctx.parse(idParams, req.params);
    const { text } = ctx.parse(chatEditBody, req.body);
    return chat.edit(user, id, text);
  });

  app.delete("/messages/:id", async (req): Promise<ChatMessage> => {
    const user = ctx.user(req);
    need();
    const { id } = ctx.parse(idParams, req.params);
    return chat.remove(user, id);
  });

  app.put("/trips/:id/chat/read", async (req): Promise<ChatReadResult> => {
    const user = ctx.user(req);
    need();
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    return chat.markRead(user, id);
  });

  /** An editor applies a suggestion card in the chat; it's made as them, marked as from trip chat. */
  app.post("/messages/:id/proposals/:proposalId/apply", async (req): Promise<ChatProposalResult> => {
    const user = ctx.user(req);
    need();
    const { id, proposalId } = ctx.parse(proposalParams, req.params);
    const message = await chat.decide(user, id, proposalId, (p, tripId) => assistant.applyCard(user, tripId, p));
    return { message };
  });

  app.post("/messages/:id/proposals/:proposalId/dismiss", async (req): Promise<ChatProposalResult> => {
    const user = ctx.user(req);
    need();
    const { id, proposalId } = ctx.parse(proposalParams, req.params);
    const message = await chat.decide(user, id, proposalId, async (p) => ({ ...p, status: "dismissed" }));
    return { message };
  });

  /** "Ask the editors in chat": a viewer posts suggestions from their private agent panel as a card. */
  app.post("/trips/:id/chat/suggestions", async (req, reply): Promise<ChatMessage> => {
    const user = ctx.user(req);
    need();
    const { id } = ctx.parse(idParams, req.params);
    const { proposalIds } = ctx.parse(chatSuggestBody, req.body);
    const { role } = await guards.trip(user, id, "viewer");
    if (hasRole(role, "editor")) throw forbidden("Editors can apply changes themselves.");
    const members = await ctx.repos.trips.members(id);
    const name = members.find((m) => m.id === user.id)?.name ?? user.name ?? "A member";
    const messageId = newId("msg");
    const picked = await assistant.takeSuggestions(user, id, proposalIds, messageId);
    if (!picked.length) throw notFound("Suggestion");
    try {
      const message = await chat.add(
        {
          id: messageId,
          tripId: id,
          kind: "card",
          text: picked.length === 1 ? "suggests a change to the plan." : `suggests ${picked.length} changes to the plan.`,
          authorId: user.id,
          authorName: name,
          askedById: user.id,
          askedByName: name,
          cardJson: JSON.stringify({ proposals: picked.map((p) => ({ ...p, status: "open" })), changes: [] }),
        },
        user.id,
      );
      void chat.mirror(id, `${name} suggests: ${picked.map((p) => p.summary).join("; ")}`);
      reply.status(201);
      return message;
    } catch (err) {
      await assistant.releaseSuggestions(user, id, messageId).catch(() => undefined);
      throw err;
    }
  });

  /** "Mirror chat" for a linked Telegram group: trip chat goes there, and messages that mention the bot come back. */
  app.put("/trips/:id/telegram/chats/:chatId/mirror", async (req): Promise<{ chatId: string; mirror: boolean }> => {
    const user = ctx.user(req);
    need();
    const { id, chatId } = ctx.parse(chatParams, req.params);
    const { on } = ctx.parse(mirrorBody, req.body);
    await guards.trip(user, id, "editor");
    if (!(await ctx.repos.telegram.setMirror(id, chatId, on))) throw notFound("Linked group");
    ctx.notify(id, { kind: "inbox" }, user.id);
    return { chatId, mirror: on };
  });
}

declare module "fastify" {
  interface FastifyInstance {
    chatAgentIdle?: () => Promise<void>;
  }
}
