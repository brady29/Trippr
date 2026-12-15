import { createHmac, timingSafeEqual } from "node:crypto";
import type { InstagramStatus } from "@gadaboo/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { badRequest, forbidden, notFound } from "../errors";
import { newLinkCode } from "../repositories/instagram";
import type { InstagramBot, InstagramMessaging } from "../services/instagram/bot";

const idParams = z.object({ id: z.string().min(1) });
const accountParams = z.object({ id: z.string().min(1), igsid: z.string().min(1).max(40) });

const attachment = z
  .object({
    type: z.string().max(40),
    payload: z
      .object({ url: z.string().max(8000).optional(), title: z.string().max(8000).optional() })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const messaging = z
  .object({
    sender: z.object({ id: z.string().max(40) }).passthrough(),
    recipient: z.object({ id: z.string().max(40) }).passthrough(),
    message: z
      .object({ mid: z.string().max(1000), text: z.string().max(50_000).optional(), attachments: z.array(attachment).max(100).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

/** The envelope only: each messaging event is checked on its own, so one odd event can't drop the rest of a batch. */
const notification = z
  .object({
    object: z.string(),
    entry: z.array(z.object({ id: z.string().max(40), messaging: z.array(z.unknown()).max(1000).optional() }).passthrough()).max(1000),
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
    const code = canLink && bot ? ((await repos.instagram.code(tripId, userId)) ?? (await repos.instagram.setCode(tripId, userId, newLinkCode()))) : null;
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
    await repos.instagram.setCode(id, user.id, newLinkCode());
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
     * Messages sent to Gadaboo's Instagram account. Only signed calls are read;
     * each message is handled once, and the answer is always 200 so Meta
     * doesn't retry something that failed on our side. Meta never resends a
     * message it got a 200 for, so one cut off after the answer is picked up
     * by the bot's own sweep instead (see InstagramBot.sweep).
     */
    hook.post("/instagram/webhook", async (req, reply) => {
      const secret = config.INSTAGRAM_APP_SECRET;
      if (!bot || !secret) throw notFound("Instagram bot");
      const signature = req.headers["x-hub-signature-256"];
      if (!validSignature((req as WithRaw).rawBody ?? Buffer.alloc(0), typeof signature === "string" ? signature : undefined, secret)) {
        throw forbidden("Bad webhook signature");
      }
      const parsed = notification.safeParse(req.body ?? {});
      if (!parsed.success || parsed.data.object !== "instagram") {
        if (!parsed.success) req.log.warn({ issues: parsed.error.issues.slice(0, 3) }, "instagram notification not understood");
        return reply.status(200).send({ ok: true });
      }
      const events: { event: InstagramMessaging; accountId: string }[] = [];
      for (const entry of parsed.data.entry) {
        for (const raw of entry.messaging ?? []) {
          const event = messaging.safeParse(raw);
          if (event.success) events.push({ event: event.data as InstagramMessaging, accountId: entry.id });
          else req.log.warn({ issues: event.error.issues.slice(0, 3) }, "instagram message skipped: not understood");
        }
      }
      // Reading a message and finding its place can take most of a minute. Meta wants a quick answer, so wait a little
      // (a plain message is usually done by then) and answer anyway; the rest finishes after. Each message is kept
      // until it is done, and the sweep afterwards handles any that an earlier instance stopped part way through.
      const work = (async () => {
        for (const { event, accountId } of events) {
          try {
            await bot.handle(event, accountId);
          } catch (e) {
            req.log.error({ err: e }, "instagram message failed");
          }
        }
        await bot.sweep();
      })();
      await Promise.race([work, new Promise((done) => setTimeout(done, config.INSTAGRAM_WEBHOOK_WAIT_MS).unref())]);
      return reply.status(200).send({ ok: true });
    });
  });
}
