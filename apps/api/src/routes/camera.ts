import { cameraFields, type CameraResult } from "@gadaboo/contracts";
import { foodProfile } from "@gadaboo/rules";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { AppError } from "../errors";
import { checkIdentification, checkTranslation } from "../services/camera/check";
import { CameraModelError, type CameraModel } from "../services/camera/model";
import { multipartScope, readUploads, uploadBodyLimit, UPLOAD_RULES } from "../services/uploads";

/** "fr-CA" → "French (Canada)"; anything Node can't name → English. */
export function languageName(tag: string | undefined): string {
  if (!tag) return "English";
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? "English";
  } catch {
    return "English";
  }
}

/**
 * The camera (spec feature 8). POST /camera takes one photo (multipart, field `photo`) with a `mode`:
 * - translate: each dish or line, translated, with a note, and flags from the member's diet and allergies;
 * - whats_this: what the photo shows, with a source link from Google Search.
 * Any signed-in member can use it; each read counts against their daily camera allowance. The photo is passed to the
 * model and dropped: nothing is stored.
 */
export function cameraRoutes(app: FastifyInstance, ctx: AppContext, options: { model: CameraModel | null }) {
  const { model } = options;
  multipartScope(app, (scope) => {
    scope.post(
      "/camera",
      { bodyLimit: uploadBodyLimit(UPLOAD_RULES.camera), config: { demoMessage: "The demo account can't use the camera. Sign in to try it." } },
      async (req): Promise<CameraResult> => {
        const user = ctx.user(req);
        if (!model) throw new AppError(503, "unavailable", "The camera needs Gemini, which isn't set up here.");
        const { files, fields } = await readUploads(req, UPLOAD_RULES.camera);
        const photo = files[0];
        if (!photo) throw new AppError(400, "file_rejected", "Take a photo or choose one to send.");
        // Empty form fields count as not sent.
        const body = ctx.parse(cameraFields, Object.fromEntries(Object.entries(fields).filter(([, v]) => v.trim() !== "")));
        const image = { mimeType: photo.mimeType, base64: photo.bytes.toString("base64") };
        const question = body.question || undefined;
        try {
          if (body.mode === "translate") {
            // The taste profile (feature 6) may not exist yet, or may have no food part: then no flags.
            const food = foodProfile(await ctx.repos.camera.tasteJson(user.id).catch(() => null));
            const raw = await ctx.ai.guard(user, "camera", () => model.translate({ image, to: languageName(body.to), food, question }));
            return checkTranslation(raw, food);
          }
          const raw = await ctx.ai.guard(user, "camera", () => model.identify({ image, place: body.place || undefined, question }));
          return checkIdentification(raw);
        } catch (error) {
          if (error instanceof CameraModelError) {
            req.log.warn({ err: error.cause ? String(error.cause) : error.message, mode: body.mode }, "camera: the model failed");
            throw new AppError(error.refused ? 422 : 502, error.refused ? "bad_request" : "unavailable", error.message);
          }
          throw error;
        }
      },
    );
  });
}
