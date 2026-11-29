import type { Hub, HubKind, LegMode } from "@trippr/contracts";

/** Which kind of hub a leg's ends are searched among: airports for flights, stations for trains; none for road and boat. */
export const hubKindFor = (mode: LegMode): HubKind | undefined => (mode === "flight" ? "airport" : mode === "boat" || mode === "road" ? undefined : "station");

/** The short code shown for a hub: the airport's IATA id, a station's code, else its name. */
export const hubCode = (h: Pick<Hub, "kind" | "id" | "code" | "name">) => (h.kind === "airport" ? h.id : (h.code ?? h.name));

/** Whether `path` is the trip page `seg` or below it, for the left menu's highlight. */
export const navActive = (path: string, base: string, seg: string) => path === `${base}/${seg}` || path.startsWith(`${base}/${seg}/`);
