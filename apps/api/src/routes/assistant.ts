import {
  ASSISTANT_MAX_MESSAGE,
  assistantAskBody,
  assistantSettingsBody,
  PROPOSAL_STALE_MESSAGE,
  type AssistantEvent,
  type AssistantProposalResult,
  type AssistantSettings,
  type AssistantThread,
} from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { AppError } from "../errors";
import { createGeminiAssistantModel, type AssistantModel } from "../services/assistant/model";
import { createAssistant, type InlineMedia } from "../services/assistant/service";
import { isAudio, multipartScope, readUploads, uploadBodyLimit, UPLOAD_RULES } from "../services/uploads";

const idParams = z.object({ id: z.string().min(1) });
const proposalParams = z.object({ id: z.string().min(1), proposalId: z.string().min(1).max(80) });
const HEARTBEAT_MS = 15_000;
/** The demo account is read-only; this is what it sees instead of the generic message. */
const DEMO_MESSAGE = "Asking the assistant is off for the demo account, so public visitors don't run up a bill. Here's an example conversation instead.";
const DEMO_PROPOSAL_MESSAGE = "The demo account is read-only, so it can't apply suggested changes.";

/** JSON questions keep the API's usual body limit; only the multipart variant may carry a photo or a clip. */
const JSON_LIMIT = 64 * 1024;

/** The agent's model: the one passed in (tests), else Gemini when it is set up, else none. */
export function assistantModelFor(ctx: AppContext, override?: AssistantModel): AssistantModel | null {
  return (
    override ??
    (ctx.gemini
      ? createGeminiAssistantModel(ctx.gemini, {
          model: ctx.config.ASSISTANT_MODEL,
          log: (feature, err) => ctx.log.warn({ err, feature }, "assistant: Gemini turned down a feature; answering without it"),
        })
      : null)
  );
}

export function assistantRoutes(app: FastifyInstance, ctx: AppContext, options: { model?: AssistantModel } = {}) {
  const { config, guards } = ctx;
  const model = assistantModelFor(ctx, options.model);
  const assistant = createAssistant(ctx, model);
  const chatOn = config.CHAT === "on";
  const allowed = new Set(config.WEB_ORIGIN.split(",").map((o) => o.trim()));

  /** My thread on this trip, and whether I can ask. */
  app.get("/trips/:id/assistant", async (req): Promise<AssistantThread> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "viewer");
    return assistant.thread(user, id, role);
  });

  /**
   * Apply one of my suggested changes: the normal API request(s), made as me.
   * If the route changed since it was suggested, it becomes stale and this
   * answers 409 with "The plan changed; ask again."
   */
  app.post(
    "/trips/:id/assistant/proposals/:proposalId/apply",
    { config: { demoMessage: DEMO_PROPOSAL_MESSAGE } },
    async (req): Promise<AssistantProposalResult> => {
      const user = ctx.user(req);
      const { id, proposalId } = ctx.parse(proposalParams, req.params);
      await guards.trip(user, id, "editor");
      const proposal = await assistant.applyProposal(user, id, proposalId);
      if (proposal.status === "stale") throw new AppError(409, "version_conflict", proposal.note ?? PROPOSAL_STALE_MESSAGE, { proposal });
      return { proposal };
    },
  );

  /** Dismiss one of my suggested changes. */
  app.post(
    "/trips/:id/assistant/proposals/:proposalId/dismiss",
    { config: { demoMessage: DEMO_PROPOSAL_MESSAGE } },
    async (req): Promise<AssistantProposalResult> => {
      const user = ctx.user(req);
      const { id, proposalId } = ctx.parse(proposalParams, req.params);
      await guards.trip(user, id, "editor");
      return { proposal: await assistant.dismissProposal(user, id, proposalId) };
    },
  );

  /** My own agent settings: "Ask me first" turns every change into a card to approve. */
  app.put("/trips/:id/assistant/settings", { config: { demoMessage: DEMO_PROPOSAL_MESSAGE } }, async (req): Promise<AssistantSettings> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { askFirst } = ctx.parse(assistantSettingsBody, req.body);
    const { role } = await guards.trip(user, id, "viewer");
    return assistant.settings(user, role, askFirst);
  });

  /** Clears my thread (today's question count stays). */
  app.delete("/trips/:id/assistant", { config: { demoMessage: DEMO_MESSAGE } }, async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    await assistant.clear(user, id);
    reply.status(204);
  });

  /**
   * Ask a question. Answers stream as server-sent events (see AssistantEvent):
   * `text` deltas, `tool` activity lines, then `done` with the stored turn
   * (references, citations) or `error`.
   *
   * As multipart/form-data (feature 15) it takes the `message` and one photo or one voice clip (up to 30 seconds,
   * 1 MB). A clip is transcribed first: the first event is `transcript`, with what was heard, which then stands for
   * the message, and changes it leads to are marked as made by voice. A photo goes with the message to Gemini, and a
   * booking in it is offered with "Save as booking".
   */
  multipartScope(app, (scope) => {
    scope.post(
      "/trips/:id/assistant",
      {
        config: { demoMessage: DEMO_MESSAGE },
        bodyLimit: uploadBodyLimit(UPLOAD_RULES.assistant),
        onRequest: async (req) => {
          const multipart = String(req.headers["content-type"] ?? "").toLowerCase().startsWith("multipart/");
          if (!multipart && Number(req.headers["content-length"] ?? 0) > JSON_LIMIT) throw new AppError(413, "bad_request", "That question is too long.");
        },
      },
      async (req, reply) => {
        const user = ctx.user(req);
        const { id } = ctx.parse(idParams, req.params);
        if (!assistant.enabled) throw new AppError(503, "unavailable", "The trip assistant is turned off here.");
        const { role } = await guards.trip(user, id, "viewer");

        let message = "";
        let clip: InlineMedia | null = null;
        let photo: InlineMedia | null = null;
        if (req.isMultipart()) {
          const { files, fields } = await readUploads(req, UPLOAD_RULES.assistant);
          message = (fields.message ?? "").trim();
          if (message.length > ASSISTANT_MAX_MESSAGE) throw new AppError(400, "bad_request", `Keep questions under ${ASSISTANT_MAX_MESSAGE} characters`);
          const file = files[0];
          if (file && isAudio(file.kind)) clip = { mimeType: file.mimeType, data: file.bytes.toString("base64") };
          else if (file) photo = { mimeType: file.mimeType, data: file.bytes.toString("base64") };
          if (!clip && !message) throw new AppError(400, "bad_request", photo ? "Say what you'd like to know about the photo." : "Ask a question");
        } else {
          message = ctx.parse(assistantAskBody, req.body).message;
        }

        const prepared = await assistant.prepare(user, id);
        // One agent turn from today's allowance (429 "ai_limit" when it's used up).
        await ctx.ai.charge(user, "agent");
        await assistant.count(user, id);

        const origin = req.headers.origin;
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
          ...(origin && allowed.has(origin) ? { "access-control-allow-origin": origin, vary: "Origin" } : {}),
        });
        const controller = new AbortController();
        // The browser closed the panel or lost the connection before the answer finished.
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        const send = (event: AssistantEvent) => {
          if (!res.writableEnded && !res.destroyed) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        };
        const heartbeat = setInterval(() => {
          if (!res.writableEnded) res.write(`: ping\n\n`);
        }, HEARTBEAT_MS);
        try {
          await ctx.ai.run(user, "agent", async () => {
            if (clip) {
              const heard = await assistant.transcribe(clip, controller.signal);
              if (!heard) {
                send({ type: "error", message: assistant.nothingHeard });
                return;
              }
              send({ type: "transcript", text: heard });
              message = heard;
            }
            const name = prepared.detail.members.find((m) => m.id === user.id)?.name ?? user.name ?? null;
            const bookings = photo ? assistant.offerBookings(user, id, role, photo, message, name) : undefined;
            await assistant.ask(
              {
                user,
                tripId: id,
                role,
                message,
                send,
                signal: controller.signal,
                via: clip ? "voice" : "agent",
                ...(clip ? { input: "voice" as const } : photo ? { input: "photo" as const } : {}),
                photo,
                ...(bookings ? { bookings } : {}),
                suggest: chatOn,
              },
              prepared,
            );
          });
        } catch (err) {
          req.log.error({ err }, "assistant failed");
          send({ type: "error", message: "Something went wrong while answering. Try again." });
        } finally {
          clearInterval(heartbeat);
          if (!res.writableEnded) res.end();
        }
      },
    );
  });
}
