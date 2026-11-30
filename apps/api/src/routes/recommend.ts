import { deckQuery, suggestionsQuery, swipeBody, type DeckResponse, type SuggestionsResponse } from "@trippr/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { notFound } from "../errors";
import { createLearner } from "../services/recommend/learn";
import { createPhotoVectors } from "../services/recommend/photos";
import { createRecommend } from "../services/recommend/service";
import type { Search } from "../services/search/service";

const idParams = z.object({ id: z.string().min(1) });

/**
 * "Suggested for this stop" (docs/data-platform-spec.md, Feature 4, Recommendations) and the swipe deck's order, both from
 * the learned preference model (docs/data-platform.md, "Learned ranking") or the hand-tuned rules (RECOMMEND_RANKER). Same
 * conventions as the other read routes: a sign-in and at least the viewer role on the trip; a non-member gets 404. Nothing
 * here calls a hosted model and there is no allowance, so the demo account gets the reads too.
 */
export function recommendRoutes(app: FastifyInstance, ctx: AppContext, options: { search: Pick<Search, "vectorMatrix"> }) {
  const { guards, repos, log } = ctx;
  const photos = createPhotoVectors({ location: ctx.config.PHOTO_VECTORS_LOCATION, log });
  const learner = createLearner({ repos, search: options.search, log, photos });
  const recommend = createRecommend({ repos, search: options.search, log, ranker: ctx.config.RECOMMEND_RANKER, learner });

  /** ?limit=&bestTime=&indoor= : the places the group is likely to like next in this stop's city, each with its reason. */
  app.get("/stops/:id/suggestions", async (req): Promise<SuggestionsResponse> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.stop(user, id, "viewer");
    const params = ctx.parse(suggestionsQuery, req.query);
    // The read-only demo account's views aren't counted.
    const response = await recommend.run(user.id, id, params, { record: !user.isDemo });
    if (!response) throw notFound("Stop");
    return response;
  });

  /** ?city=&limit= : the next swipe cards for the member asking (ideas they haven't voted on), the likeliest yes first. */
  app.get("/trips/:id/deck", async (req): Promise<DeckResponse> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    return recommend.deck(user.id, id, ctx.parse(deckQuery, req.query));
  });

  /** { dir, position?, source?, ranker?, score? }: what the member did with a swipe card. The vote goes to PUT /activities/:id/vote. */
  app.put("/activities/:id/swipe", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.activity(user, id, "viewer");
    await recommend.swipe(user.id, id, ctx.parse(swipeBody, req.body));
    reply.status(204);
  });

  /** Undo: forget the member's swipe on this card. */
  app.delete("/activities/:id/swipe", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.activity(user, id, "viewer");
    await recommend.swipe(user.id, id, null);
    reply.status(204);
  });
}
