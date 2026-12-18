import { forbidden } from "../../errors";
import type { LiveChange } from "../../live";
import type { Repositories } from "../../repositories";
import type { Fx } from "../fx/service";
import type { Guards } from "../guards";
import type { Places } from "../places/service";

/**
 * Whoever a change is made as: a signed-in member, the person who sent an inbox message, or the member who
 * pressed Apply on one of the assistant's suggestions. Every operation checks this person's role on the trip.
 */
export interface Actor {
  id: string;
  name?: string | null;
  isDemo?: boolean;
}

export interface OpsDeps {
  repos: Repositories;
  guards: Guards;
  places: Places;
  fx: Fx;
  /** Looks up ideas in the background for cities the catalogue doesn't cover. */
  ideas: { ensure(tripId: string, cityCodes: string[]): Promise<void> };
  /** Tell everyone viewing the trip that `by` just changed something. */
  notify(tripId: string, change: LiveChange, by: string): void;
}

/** The demo account can look at everything it is invited to and change nothing. */
export function refuseDemo(actor: Actor): void {
  if (actor.isDemo) throw forbidden("The demo account is read-only");
}
