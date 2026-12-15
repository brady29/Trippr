import type { Hub, HubKind, LegMode } from "@gadaboo/contracts";

/** Which kind of hub a leg's ends are searched among: airports for flights, stations for trains; none for road and boat. */
export const hubKindFor = (mode: LegMode): HubKind | undefined => (mode === "flight" ? "airport" : mode === "boat" || mode === "road" ? undefined : "station");

/**
 * The station or airport a ticket most likely uses in a city: the kind that suits the mode, else the first listed.
 * Road has no obvious hub, so it gets none.
 */
export function likelyHub(hubs: readonly Hub[], mode: LegMode): Hub | undefined {
  if (mode === "road") return undefined;
  const kind = hubKindFor(mode);
  const pool = kind ? hubs.filter((h) => h.kind === kind) : hubs;
  const prefer = mode === "hsr" ? ["hsr", "rail"] : mode === "train" ? ["rail", "hsr"] : mode === "maglev" ? ["maglev"] : mode === "boat" ? ["ferry"] : [];
  const match = prefer.map((k) => pool.find((h) => h.stationKind === k)).find(Boolean);
  // A boat with no ferry terminal on file has nothing sensible to suggest.
  return match ?? (mode === "boat" ? undefined : pool[0]);
}

/** The short code shown for a hub: the airport's IATA id, a station's code, else its name. */
export const hubCode = (h: Pick<Hub, "kind" | "id" | "code" | "name">) => (h.kind === "airport" ? h.id : (h.code ?? h.name));

/** Whether `path` is the trip page `seg` or below it, for the left menu's highlight. */
export const navActive = (path: string, base: string, seg: string) => path === `${base}/${seg}` || path.startsWith(`${base}/${seg}/`);
