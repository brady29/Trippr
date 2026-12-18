import type { CreateLegBody, Hub, HubKind, LegMode } from "@gadaboo/contracts";
import { FLIGHT_TAXI_MINUTES, type LegOption, type TravelMode } from "@gadaboo/rules";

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

/** How a "best way" option becomes a ticket: the leg mode and the station kinds that suit it, best first. */
export const OPTION_LEG: Record<TravelMode, { mode: LegMode; stations: string[] }> = {
  flight: { mode: "flight", stations: [] },
  hsr: { mode: "hsr", stations: ["hsr", "rail"] },
  train: { mode: "train", stations: ["rail", "hsr"] },
  bus: { mode: "road", stations: [] },
  car: { mode: "road", stations: [] },
  boat: { mode: "boat", stations: ["ferry"] },
};

/**
 * The idea ticket "+ Return home" adds for a "best way" option: its mode, hubs and ride time, and no price. The
 * option's price is a Leg estimate (or at best a Live fare), and a Leg price without a priceSource counts as
 * entered, Known money, so saving it would pass a guess off as a figure someone typed. The Estimate already models
 * the way home from the ticket's mode; the price is added when someone enters or books it.
 */
export function returnHomeLegBody<H extends Pick<Hub, "kind" | "id">>(
  option: Pick<LegOption, "mode" | "rideMinutes">,
  from: H,
  to: H,
): Omit<CreateLegBody, "version" | "from" | "to"> & { from: H; to: H } {
  return {
    mode: OPTION_LEG[option.mode].mode,
    // The Hubs as given: whole ones make the ticket a Route edit that can be previewed.
    from,
    to,
    durationMin: Math.max(0, Math.round(option.rideMinutes - (option.mode === "flight" ? FLIGHT_TAXI_MINUTES : 0))),
    status: "idea",
  };
}
