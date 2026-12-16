import { changeSetListQuery, type ChangeSetList, type ChangeSetUndoResult } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { createChangeSets } from "../services/changesets/service";

const idParams = z.object({ id: z.string().min(1).max(80) });
const DEMO_UNDO_MESSAGE = "The demo account is read-only, so it can't undo changes.";

/** Change sets: what the agent changed on each route, and Undo (P2). */
export function changeSetRoutes(app: FastifyInstance, ctx: AppContext) {
  const { guards } = ctx;
  const changeSets = createChangeSets(ctx);

  /** Recent changes on the trip, newest first, for the route page's History sheet. Every member can see them. */
  app.get("/trips/:id/changesets", async (req): Promise<ChangeSetList> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { limit } = ctx.parse(changeSetListQuery, req.query);
    const { role } = await guards.trip(user, id, "viewer");
    return { changeSets: await changeSets.list(user, id, role, limit) };
  });

  /**
   * Undo a change set, as the member asking (an editor or owner). 409 when the
   * route changed after it, when it would remove something booked, or when
   * it was already undone.
   */
  app.post("/changesets/:id/undo", { config: { demoMessage: DEMO_UNDO_MESSAGE } }, async (req): Promise<ChangeSetUndoResult> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return changeSets.undo(user, id);
  });
}
