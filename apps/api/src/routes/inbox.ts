import { timingSafeEqual } from "node:crypto";
import { acceptBody, assignHeldBody, pasteBody, type InboxItem, type InboxResult, type UserInboxResult } from "@gadaboo/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { AppError, forbidden, notFound } from "../errors";
import { newToken } from "../ids";
import { multipartScope, readUploads, uploadBodyLimit, UPLOAD_RULES } from "../services/uploads";

const idParams = z.object({ id: z.string().min(1) });

/** The fields of Postmark's inbound webhook that Gadaboo uses; everything else is ignored. */
const postmarkInbound = z
  .object({
    From: z.string().optional(),
    FromName: z.string().optional(),
    FromFull: z.object({ Email: z.string().optional(), Name: z.string().optional() }).partial().optional(),
    To: z.string().optional(),
    ToFull: z.array(z.object({ Email: z.string().optional(), MailboxHash: z.string().optional() }).partial()).optional(),
    CcFull: z.array(z.object({ Email: z.string().optional() }).partial()).optional(),
    BccFull: z.array(z.object({ Email: z.string().optional() }).partial()).optional(),
    /** The address the mail was delivered to (the envelope recipient), which may be in none of To, Cc or Bcc. */
    OriginalRecipient: z.string().optional(),
    MailboxHash: z.string().optional(),
    Subject: z.string().optional(),
    TextBody: z.string().optional(),
    HtmlBody: z.string().optional(),
    Headers: z.array(z.object({ Name: z.string(), Value: z.string() })).optional(),
    Attachments: z
      .array(z.object({ Name: z.string().optional(), Content: z.string().optional(), ContentType: z.string().optional(), ContentLength: z.number().optional() }))
      .optional(),
  })
  .passthrough();

/** Keep booking references to the people allowed to see them. */
function redact(item: InboxItem, canSeePrivate: boolean): InboxItem {
  if (canSeePrivate || !item.suggestion || item.suggestion.kind === "activity" || item.suggestion.kind === "expense") return item;
  const suggestion = item.suggestion.kind === "leg" ? { ...item.suggestion, bookingRef: null, seat: null } : { ...item.suggestion, bookingRef: null };
  return { ...item, suggestion };
}

function secretMatches(req: FastifyRequest, secret: string): boolean {
  const query = (req.query as Record<string, unknown>)?.secret;
  let given = typeof query === "string" ? query : "";
  const header = req.headers.authorization;
  if (!given && header?.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    given = decoded.slice(decoded.indexOf(":") + 1);
  }
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** SPF or DKIM passed for the sender's domain, per the headers the email service adds. */
function senderAuthenticated(headers: { Name: string; Value: string }[] = []): boolean {
  return headers.some(
    (h) =>
      (/^received-spf$/i.test(h.Name) && /^\s*pass\b/i.test(h.Value)) ||
      (/^authentication-results$/i.test(h.Name) && /\b(dkim|spf)=pass\b/i.test(h.Value)),
  );
}

export function inboxRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards, config } = ctx;

  const addressFor = (token: string | null) => {
    const base = config.INBOX_EMAIL_ADDRESS;
    if (!base || !token) return null;
    const [local, domain] = base.split("@");
    return `${local}+${token}@${domain}`;
  };

  async function ensureToken(tripId: string) {
    return (await repos.inbox.getToken(tripId)) ?? (await repos.inbox.setToken(tripId, newToken()));
  }

  /** The trip's inbox: what was read from each message and what happened to it. Editors only. */
  app.get("/trips/:id/inbox", async (req): Promise<InboxResult> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "editor");
    const canSeePrivate = !user.isDemo;
    const items = await repos.inbox.list(id);
    return {
      items: items.map((i) => redact(i, canSeePrivate)),
      // A guest gets the address once they sign up (spec feature 2): it lets anyone who has it add to the trip.
      address: config.INBOX_EMAIL_ADDRESS && !user.guest ? addressFor(await ensureToken(id)) : null,
      reader: ctx.inboxReader.name,
      lookup: ctx.lookupModel != null,
      canSeePrivate,
    };
  });

  /** Paste a confirmation, a link or a note instead of emailing it. */
  app.post("/trips/:id/inbox", { bodyLimit: 256 * 1024 }, async (req, reply): Promise<InboxItem[]> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "editor");
    const body = ctx.parse(pasteBody, req.body);
    const items = await ctx.inbox.receive({
      tripId: id,
      source: "paste",
      from: user.email ?? null,
      fromName: user.name ?? null,
      subject: body.subject ?? null,
      text: body.text,
      sender: { id: user.id, name: user.name ?? null, role },
      trusted: true,
    });
    reply.status(201);
    return items;
  });

  /**
   * Upload photos (receipts, booking screenshots) and PDFs (tickets, invoices) instead of emailing them: up to 3
   * files of 10 MB, read the same way as an emailed message's attachments. An optional `text` field goes with them.
   */
  multipartScope(app, (scope) => {
    scope.post("/trips/:id/inbox/upload", { bodyLimit: uploadBodyLimit(UPLOAD_RULES.inbox) }, async (req, reply): Promise<InboxItem[]> => {
      const user = ctx.user(req);
      const { id } = ctx.parse(idParams, req.params);
      const { role } = await guards.trip(user, id, "editor");
      if (ctx.inboxReader.name !== "gemini") throw new AppError(503, "unavailable", "Reading files needs Gemini, which isn't set up here. Paste the text instead.");
      const { files, fields } = await readUploads(req, UPLOAD_RULES.inbox);
      if (!files.length) throw new AppError(400, "file_rejected", "Choose a photo or a PDF to upload.");
      const items = await ctx.inbox.receive({
        tripId: id,
        source: "upload",
        from: user.email ?? null,
        fromName: user.name ?? null,
        subject: files.map((f) => f.filename).filter(Boolean).join(", ").slice(0, 200) || null,
        text: fields.text ?? "",
        pdfs: files.filter((f) => f.kind === "pdf").map((f) => ({ name: f.filename || "upload.pdf", base64: f.bytes.toString("base64") })),
        images: files
          .filter((f) => f.kind !== "pdf")
          .map((f) => ({ name: f.filename || "photo", mediaType: f.mimeType as "image/jpeg" | "image/png" | "image/webp" | "image/heic", base64: f.bytes.toString("base64") })),
        sender: { id: user.id, name: user.name ?? null, role },
        trusted: true,
      });
      reply.status(201);
      return items;
    });
  });

  /** A new address for the trip; the old one stops working. Owner only. */
  app.post("/trips/:id/inbox/address", async (req): Promise<{ address: string | null }> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "owner");
    return { address: addressFor(await repos.inbox.setToken(id, newToken())) };
  });

  async function itemFor(req: FastifyRequest) {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const item = await repos.inbox.get(id);
    if (!item) throw notFound("Inbox item");
    await guards.trip(user, item.tripId, "editor");
    return { user, item };
  }

  app.post("/inbox/:id/accept", async (req): Promise<InboxItem> => {
    const { user, item } = await itemFor(req);
    const body = ctx.parse(acceptBody, req.body);
    return ctx.inbox.apply(item.id, { id: user.id, name: user.name ?? null }, body);
  });

  app.post("/inbox/:id/dismiss", async (req): Promise<InboxItem> => {
    const { user, item } = await itemFor(req);
    return ctx.inbox.dismiss(item.id, user.id);
  });

  /** Look for the place behind an idea or hotel again, e.g. after "Couldn't find the place". */
  app.post("/inbox/:id/lookup", async (req): Promise<InboxItem> => {
    const { user, item } = await itemFor(req);
    // Another Gemini call, so another read from today's allowance.
    const again = () => ctx.inbox.lookupAgain(item.id, { id: user.id, name: user.name ?? null });
    const updated = ctx.lookupModel ? await ctx.ai.guard(user, "read", again) : await again();
    return redact(updated, !user.isDemo);
  });

  /** Takes an item the inbox added off the trip again. Editors only. */
  app.post("/inbox/:id/undo", async (req): Promise<InboxItem> => {
    const { user, item } = await itemFor(req);
    return redact(await ctx.inbox.undo(item.id, { id: user.id, name: user.name ?? null }), !user.isDemo);
  });

  // --- the person's own address -------------------------------------------------

  async function me(req: FastifyRequest) {
    const user = ctx.user(req);
    return { ...(await repos.users.upsert({ id: user.id })), isDemo: user.isDemo };
  }

  /** Mail sent to your own address that is waiting for you to pick its trip. */
  app.get("/me/inbox", async (req): Promise<UserInboxResult> => ctx.personalInbox.list(await me(req)));

  app.post("/me/inbox/:id/assign", async (req, reply): Promise<InboxItem[]> => {
    const user = await me(req);
    const { id } = ctx.parse(idParams, req.params);
    const { tripId } = ctx.parse(assignHeldBody, req.body);
    await guards.trip(ctx.user(req), tripId, "editor");
    const items = await ctx.personalInbox.assign(user, id, tripId);
    reply.status(201);
    return items;
  });

  app.post("/me/inbox/:id/dismiss", async (req, reply) => {
    const { id } = ctx.parse(idParams, req.params);
    await ctx.personalInbox.dismiss(await me(req), id);
    reply.status(204);
  });

  /**
   * Postmark's inbound webhook. Mail to someone's own address (username@INBOX_USER_DOMAIN) goes to the personal
   * inbox. Otherwise the trip is found from the secret after the "+" in the trip address it was sent to. Anything else
   * is accepted and dropped so addresses can't be probed.
   */
  app.post("/inbound/postmark", { bodyLimit: 25 * 1024 * 1024 }, async (req, reply) => {
    const secret = config.INBOX_WEBHOOK_SECRET;
    if (!secret) throw notFound("Inbound email");
    if (!secretMatches(req, secret)) throw forbidden("Bad webhook secret");
    const mail = postmarkInbound.parse(req.body ?? {});
    const fromEmail = mail.FromFull?.Email ?? mail.From ?? null;
    const pdfs =
      ctx.inboxReader.name === "gemini"
        ? (mail.Attachments ?? [])
            .filter((a) => a.ContentType === "application/pdf" && a.Content && (a.ContentLength ?? a.Content.length) <= 4_000_000)
            .slice(0, 2)
            .map((a) => ({ name: a.Name ?? "attachment.pdf", base64: a.Content! }))
        : [];
    // Photos of receipts and booking screenshots, for Gemini to read (the basic reader can't).
    const imageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
    const images =
      ctx.inboxReader.name === "gemini"
        ? (mail.Attachments ?? [])
            .filter((a) => imageTypes.includes(a.ContentType as (typeof imageTypes)[number]) && a.Content && (a.ContentLength ?? a.Content.length) <= 4_000_000)
            .slice(0, 3)
            .map((a) => ({ name: a.Name ?? "photo", mediaType: a.ContentType as (typeof imageTypes)[number], base64: a.Content! }))
        : [];

    const recipients = [
      mail.OriginalRecipient,
      ...[mail.ToFull, mail.CcFull, mail.BccFull].flatMap((list) => (list ?? []).map((r) => r.Email)),
      ...(mail.To ?? "").split(","),
    ].filter((r): r is string => Boolean(r?.trim()));
    const personal = await ctx.personalInbox.receive({
      recipients,
      from: fromEmail,
      fromName: mail.FromFull?.Name ?? mail.FromName ?? null,
      subject: mail.Subject ?? null,
      text: mail.TextBody ?? "",
      html: mail.HtmlBody ?? null,
      pdfs,
      images,
      headers: mail.Headers ?? [],
    });
    if (personal) return { ok: true };

    const token = mail.MailboxHash || mail.ToFull?.find((t) => t.MailboxHash)?.MailboxHash || "";
    const tripId = token ? await repos.inbox.tripByToken(token) : null;
    if (!tripId) {
      req.log.info("inbound email for an unknown trip address");
      return reply.status(200).send({ ok: true });
    }
    const member = fromEmail ? await repos.inbox.memberByEmail(tripId, fromEmail) : null;
    await ctx.inbox.receive({
      tripId,
      source: "email",
      images,
      from: fromEmail,
      fromName: mail.FromFull?.Name ?? mail.FromName ?? null,
      subject: mail.Subject ?? null,
      text: mail.TextBody ?? "",
      html: mail.HtmlBody ?? null,
      pdfs,
      sender: member ? { id: member.id, name: member.name, role: member.role } : null,
      trusted: senderAuthenticated(mail.Headers),
    });
    return { ok: true };
  });
}
