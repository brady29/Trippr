import { tasteBody, type MemberTaste, type TastePairs, type TasteView } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { forbidden } from "../errors";

const idParams = z.object({ id: z.string().min(1) });

/**
 * Each person's taste quiz (spec feature 6). The quiz belongs to the person and follows them to every trip; other
 * members see only the persona line, interests and pace.
 */
export function tasteRoutes(app: FastifyInstance, ctx: AppContext) {
  const { guards } = ctx;

  /** Your quiz answers and persona line; `asked` is false until you answered or skipped it once. */
  app.get("/me/taste", async (req): Promise<TasteView> => ctx.taste.view(ctx.user(req).id));

  /** Save the quiz (all of it, every answer optional), or `{skipped: true}` for "Not now". */
  app.put("/me/taste", { config: { demoMessage: "The demo account can't take the taste quiz" } }, async (req): Promise<TasteView> => {
    const user = ctx.user(req);
    if (user.isDemo) throw forbidden("The demo account can't take the taste quiz");
    return ctx.taste.save(user, ctx.parse(tasteBody, req.body));
  });

  /** The "this or that" pairs: six pairs of catalogue places with a photo each when one is known. */
  app.get("/me/taste/pairs", async (req, reply): Promise<TastePairs> => {
    const user = ctx.user(req);
    reply.header("cache-control", "private, max-age=600");
    return ctx.taste.pairs(user.id);
  });

  /** What everyone on the trip said about themselves: persona lines, interests and pace. Never food notes. */
  app.get("/trips/:id/tastes", async (req): Promise<MemberTaste[]> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    return ctx.taste.members(id);
  });
}
