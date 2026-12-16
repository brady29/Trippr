import { SEED_MAX_PLACES, seedBody, seedIdeasBody, type SeedIdeasResult, type SeedResult } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { AppError, notFound } from "../errors";
import { nowIso } from "../ids";
import { findLinks, previewLinks } from "../services/inbox/links";
import { SeedReaderError, type SeedInput } from "../services/seed/reader";
import { buildSeedResult, graphCityResolver, safeUrl, seedItems } from "../services/seed/service";
import { multipartScope, readUploads, uploadBodyLimit, UPLOAD_RULES } from "../services/uploads";

const idParams = z.object({ id: z.string().min(1) });

/** JSON bodies on the seed route keep the API's usual 64 KB limit; only a file upload may be bigger. */
const JSON_LIMIT = 64 * 1024;

/**
 * Start a trip from a link or a screenshot (docs/mindtrip-features-spec.md, feature 5).
 *
 * - `POST /seed` reads a link, some text, or one photo or PDF (multipart, with an optional `text` field) and answers
 *   with a SeedResult: cities, a country, a length, a title and the places it names. Anyone signed in may call it,
 *   guests included; it's one read from the caller's AI allowance (none when only the basic reader runs).
 * - `POST /trips/:id/seed` adds a seed's places to a trip as ideas, through the inbox's lookup and apply steps: the
 *   first SEED_MAX_PLACES straight away, the rest waiting in the inbox for a person. With the place lookup on it's
 *   another read, since each place is looked up with Gemini.
 */
export function seedRoutes(app: FastifyInstance, ctx: AppContext) {
  const { config, repos, guards } = ctx;
  const on = () => config.SEED !== "off";

  multipartScope(app, (scope) => {
    scope.post(
      "/seed",
      {
        bodyLimit: uploadBodyLimit(UPLOAD_RULES.seed),
        config: { demoMessage: "The demo is read-only. Sign in to start a trip of your own." },
        preParsing: async (req) => {
          const multipart = typeof req.isMultipart === "function" && req.isMultipart();
          if (!multipart && Number(req.headers["content-length"] ?? 0) > JSON_LIMIT) throw new AppError(413, "bad_request", "That's too long. Paste a link or a shorter text.");
        },
      },
      async (req): Promise<SeedResult> => {
        if (!on()) throw notFound("Starting from a link");
        const user = ctx.user(req);
        const reader = ctx.seedReader;

        let url: string | null = null;
        let text = "";
        let file: SeedInput["file"] = null;
        if (typeof req.isMultipart === "function" && req.isMultipart()) {
          if (reader.name === "basic") throw new AppError(503, "unavailable", "Reading photos and PDFs needs Gemini, which isn't set up here. Paste the text instead.");
          const { files, fields } = await readUploads(req, UPLOAD_RULES.seed);
          const f = files[0];
          text = (fields.text ?? "").trim();
          url = safeUrl(fields.url);
          if (f) file = { name: f.filename || (f.kind === "pdf" ? "upload.pdf" : "photo"), mimeType: f.mimeType, base64: f.bytes.toString("base64") };
          if (!file && !text && !url) throw new AppError(400, "file_rejected", "Choose a screenshot or a PDF, or paste a link.");
        } else {
          const body = ctx.parse(seedBody, req.body);
          url = safeUrl(body.url);
          text = body.text ?? "";
        }
        // A link pasted into the text is the link to read.
        url ??= findLinks(text, 1)[0] ?? null;

        const read = async () => {
          const links = url ? await previewLinks([url], { fetchPreviews: config.INBOX_LINK_PREVIEWS }) : [];
          const cities = await repos.cities.search("", 200);
          const input: SeedInput = { url, text, links, file };
          let found;
          try {
            found = await reader.read(input, { cities: cities.map((c) => ({ code: c.code, name: c.name, countryName: c.countryName })), today: nowIso().slice(0, 10) });
          } catch (error) {
            if (error instanceof SeedReaderError) throw new AppError(502, "unavailable", error.message);
            throw error;
          }
          return buildSeedResult(found, input, graphCityResolver(repos));
        };
        // Only Gemini costs anything: the basic reader (cities named in pasted text) is free.
        return reader.name === "basic" ? ctx.ai.run(user, "read", read) : ctx.ai.guard(user, "read", read);
      },
    );
  });

  app.post("/trips/:id/seed", async (req, reply): Promise<SeedIdeasResult> => {
    if (!on()) throw notFound("Starting from a link");
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "editor");
    const body = ctx.parse(seedIdeasBody, req.body);
    const all = [...body.places, ...body.more];
    if (!all.length) return { added: 0, waiting: 0 };
    const url = safeUrl(body.url);
    const add = () =>
      ctx.inbox.receive({
        tripId: id,
        source: "seed",
        from: user.email ?? null,
        fromName: user.name ?? null,
        subject: "Places from the link the trip started with",
        // The link goes in as the message, so the lookup may keep it as a source.
        text: url ?? "",
        found: seedItems(all, url),
        maxLookups: SEED_MAX_PLACES,
        autoLimit: body.places.length,
        sender: { id: user.id, name: user.name ?? null, role },
        trusted: true,
      });
    // Each place is looked up with Gemini (one read for the lot); without the lookup it costs nothing.
    const items = ctx.placeLookup && body.places.length ? await ctx.ai.guard(user, "read", add) : await add();
    reply.status(201);
    return {
      added: items.filter((i) => i.status === "applied").length,
      waiting: items.filter((i) => i.status === "pending" || i.status === "failed").length,
    };
  });
}
