import type { FileUrl } from "@gadaboo/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { AppError, notFound } from "../errors";

const idParams = z.object({ id: z.string().uuid() });
const signedQuery = z.object({ exp: z.string().max(12), sig: z.string().max(64) });

/**
 * Files kept for a trip (chat photos). GET /files/:id answers members of the file's trip with a short-lived URL to
 * read it from: a signed Cloud Storage URL, or (without a bucket) this API's /files/:id/raw with a signature.
 */
export function fileRoutes(app: FastifyInstance, ctx: AppContext) {
  const { config, guards } = ctx;
  const publicBase = (req: FastifyRequest) => (config.PUBLIC_API_URL ?? `${req.protocol}://${req.host}`).replace(/\/+$/, "");

  app.get("/files/:id", async (req, reply): Promise<FileUrl> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    if (!ctx.files) throw new AppError(503, "unavailable", "Keeping files is turned off on this server.");
    const file = await ctx.files.find(id);
    if (!file) throw notFound("File");
    // Not a member: the same 404 as a file that doesn't exist.
    await guards.trip(user, file.tripId, "viewer");
    const signed = await ctx.files.signedUrl(file, { apiBase: publicBase(req) });
    reply.header("cache-control", "private, no-store");
    return { ...signed, contentType: file.contentType };
  });

  /** The bytes behind a local signed URL. The signature is the credential, so this needs no sign-in. */
  app.get("/files/:id/raw", async (req, reply) => {
    const { id } = ctx.parse(idParams, req.params);
    const { exp, sig } = ctx.parse(signedQuery, req.query);
    const found = ctx.files ? await ctx.files.readSigned(id, exp, sig) : null;
    if (!found) throw new AppError(403, "forbidden", "This link has expired. Open the photo again.");
    return reply
      .header("content-type", found.file.contentType)
      .header("cache-control", "private, max-age=300")
      .header("content-disposition", "inline")
      .send(found.bytes);
  });
}
