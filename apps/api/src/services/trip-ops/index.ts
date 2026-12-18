import { activityOps } from "./activities";
import { expenseOps } from "./expenses";
import { lodgingOps } from "./lodging";
import { routeOps } from "./routes";
import type { OpsDeps } from "./shared";

/**
 * Everything that can be done to a trip, as whoever is doing it. Each operation takes the actor first, checks
 * their role on the trip that owns the thing, checks the input against its schema, makes the change, tells open
 * clients, and answers with what the actor may see.
 *
 * The HTTP handlers, the inbox and the assistant's Apply are all callers of this one module, so a ticket added
 * by hand, from a forwarded email or from a suggestion goes through the same rules.
 */
export function createTripOps(deps: OpsDeps) {
  return {
    routes: routeOps(deps),
    lodging: lodgingOps(deps),
    activities: activityOps(deps),
    expenses: expenseOps(deps),
  };
}

export type TripOps = ReturnType<typeof createTripOps>;
export type { Actor, OpsDeps } from "./shared";
export type { AtVersion } from "./routes";
export { pinNote } from "./activities";
