import { createHmac, timingSafeEqual } from "node:crypto";
import type { InstagramStatus } from "@trippr/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { badRequest, forbidden, notFound } from "../errors";
import { newToken } from "../ids";
import type { InstagramBot, InstagramMessaging } from "../services/instagram/bot";

const idParams = z.object({ id: z.string().min(1) });
const accountParams = z.object({ id: z.string().min(1), igsid: z.string().min(1).max(40) });

const attachment = z
  .object({
    type: z.string().max(40),
    payload: z
      .object({ url: z.string().max(4000).optional(), title: z.string().max(4000).optional() })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const messaging = z
  .object({
    sender: z.object({ id: z.string().max(40) }).passthrough(),
    recipient: z.object({ id: z.string().max(40) }).passthrough(),
    message: z
      .object({ mid: z.string().max(400), text: z.string().max(8000).optional(), attachments: z.array(attachment).max(20).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

const notification = z
  .object({
    object: z.string(),
    entry: z.array(z.object({ id: z.string().max(40), messaging: z.array(messaging).max(1000).optional() }).passthrough()).max(1000),
  })
  .passthrough();

function sameText(given: string | undefined, expected: string): boolean {
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Meta signs each call with the app secret: X-Hub-Signature-256 is "sha256=" and the HMAC of the exact bytes sent. */
export function validSignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  const expected = `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`;
  return sameText(header?.trim().toLowerCase(), expected);
}

type WithRaw = FastifyRequest & { rawBody?: Buffer };

export function instagramRoutes(app: FastifyInstance, ctx: AppContext, bot: InstagramBot | null) {
  const { repos, guards, config } = ctx;
  const username = config.INSTAGRAM_USERNAME ?? null;

  const status = async (tripId: string, userId: string, canLink: boolean): Promise<InstagramStatus> => {
    const code = canLink && bot ? ((await repos.instagram.code(tripId, userId)) ?? (await repos.instagram.setCode(tripId, userId, newToken().slice(0, 16)))) : null;
    return {
      enabled: bot !== null,
      username,
      code,
      dmLink: bot && username ? `https://ig.me/m/${username}` : null,
      accounts: await repos.instagram.list(tripId),
    };
  };

  /** The Inbox's Instagram panel: whether the bot is on, this member's link code, and the linked accounts. */
  app.get("/trips/:id/instagram", async (req): Promise<InstagramStatus> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    return status(id, user.id, !user.isDemo);
  });

  /** A new link code; the old one stops working (accounts already linked stay linked). */
  app.post("/trips/:id/instagram/code", async (req): Promise<InstagramStatus> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    if (!bot) throw notFound("Instagram bot");
    await repos.instagram.setCode(id, user.id, newToken().slice(0, 16));
    return status(id, user.id, true);
  });

  app.delete("/trips/:id/instagram/accounts/:igsid", async (req): Promise<InstagramStatus> => {
    const user = ctx.user(req);
    const { id, igsid } = ctx.parse(accountParams, req.params);
    await guards.trip(user, id, "editor");
    if (!(await repos.instagram.unlink(igsid, id))) throw notFound("Linked Instagram account");
    ctx.notify(id, { kind: "inbox" }, user.id);
    return status(id, user.id, !user.isDemo);
  });

  // The webhook needs the exact bytes Meta sent to check the signature, so it gets its own JSON parser.
  void app.register(async (hook) => {
    hook.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 1024 * 1024 }, (req, body: Buffer, done) => {
      (req as WithRaw).rawBody = body;
      if (!body.length) return done(null, {});
      try {
        done(null, JSON.parse(body.toString("utf8")));
      } catch {
        done(badRequest("Body is not JSON"), undefined);
      }
    });

    /** Meta checks the webhook address once, when it is set in the App Dashboard: echo the challenge if the token matches. */
    hook.get("/instagram/webhook", async (req, reply) => {
      const verify = config.INSTAGRAM_VERIFY_TOKEN;
      if (!bot || !verify) throw notFound("Instagram bot");
      const q = req.query as Record<string, unknown>;
      const token = typeof q["hub.verify_token"] === "string" ? q["hub.verify_token"] : undefined;
      const challenge = typeof q["hub.challenge"] === "string" ? q["hub.challenge"] : "";
      if (q["hub.mode"] !== "subscribe" || !sameText(token, verify) || !/^[A-Za-z0-9_-]{1,200}$/.test(challenge)) {
        throw forbidden("Bad verify token");
      }
      return reply.type("text/plain").send(challenge);
    });

    /**
     * Messages sent to Trippr's Instagram account. Only signed calls are read;
     * each message is handled once, and the answer is always 200 so Meta
     * doesn't retry something that failed on our side.
     */
    hook.post("/instagram/webhook", async (req, reply) => {
      const secret = config.INSTAGRAM_APP_SECRET;
      if (!bot || !secret) throw notFound("Instagram bot");
      const signature = req.headers["x-hub-signature-256"];
      if (!validSignature((req as WithRaw).rawBody ?? Buffer.alloc(0), typeof signature === "string" ? signature : undefined, secret)) {
        throw forbidden("Bad webhook signature");
      }
      const parsed = notification.safeParse(req.body ?? {});
      if (!parsed.success || parsed.data.object !== "instagram") return reply.status(200).send({ ok: true });
      for (const entry of parsed.data.entry) {
        for (const event of entry.messaging ?? []) {
          try {
            await bot.handle(event as InstagramMessaging, entry.id);
          } catch (e) {
            req.log.error({ err: e }, "instagram message failed");
          }
        }
      }
      return reply.status(200).send({ ok: true });
    });
  });
}
