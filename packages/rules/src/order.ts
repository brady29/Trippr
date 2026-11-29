import { distanceKm, travelOptions, type KnownLink, type PlaceFacts } from "./travel";

/**
 * Suggest a better order: the order of stops with the least travel, keeping
 * the first stop first (that's where the trip starts) and skipping any order
 * the caller rules out (one that would move a booking).
 *
 * "Least travel" is door-to-door time where the trip knows how places
 * connect (stored timetable links win, otherwise estimates for flying,
 * trains, buses and driving from what each place has), and straight-line
 * distance when it doesn't.
 */
export interface OrderStop {
  id: string;
  lat: number;
  lon: number;
  /** City code, to look up travel times. */
  code?: string;
}

export interface OrderResult {
  ids: string[];
  km: number;
  /** The current order's travel, for "saves about …". */
  currentKm: number;
}

export interface TimedOrderResult extends OrderResult {
  /** Door-to-door minutes for the suggested order and the current one. */
  minutes: number;
  currentMinutes: number;
  /** How many legs of the suggested order use a stored timetable link rather than an estimate. */
  storedLegs: number;
}

export function routeKm(stops: readonly OrderStop[]): number {
  return routeCost(stops, distanceKm);
}

function routeCost<T>(stops: readonly T[], cost: (a: T, b: T) => number): number {
  let total = 0;
  for (let i = 1; i < stops.length; i++) total += cost(stops[i - 1]!, stops[i]!);
  return total;
}

function* permutations<T>(items: T[]): Generator<T[]> {
  if (items.length <= 1) {
    yield items;
    return;
  }
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const p of permutations(rest)) yield [items[i]!, ...p];
  }
}

/**
 * The order with the lowest total `cost` between consecutive stops. Exact
 * for up to 8 stops; above that, a local search (reverse a stretch, or move
 * one stop) from the current order and any seeds, until nothing improves. `allowed` decides whether an order may be
 * suggested at all; the current order is always allowed.
 */
export function bestOrderBy<T extends { id: string }>(
  stops: readonly T[],
  cost: (a: T, b: T) => number,
  allowed: (ids: string[]) => boolean = () => true,
  /** Other orders (ids, first stop first) to start the local search from as well as the current one. */
  seeds: readonly string[][] = [],
): { ids: string[]; cost: number; currentCost: number } {
  const currentCost = routeCost(stops, cost);
  if (stops.length < 3) return { ids: stops.map((s) => s.id), cost: currentCost, currentCost };
  const [first, ...rest] = stops;
  let best = { ids: stops.map((s) => s.id), cost: currentCost };

  if (stops.length <= 8) {
    for (const p of permutations(rest)) {
      const order = [first!, ...p];
      const c = routeCost(order, cost);
      if (c < best.cost - 1e-6) {
        const ids = order.map((s) => s.id);
        if (allowed(ids)) best = { ids, cost: c };
      }
    }
    return { ...best, currentCost };
  }

  // Local search from the current order and every seed: reverse a stretch (2-opt) or move one stop elsewhere,
  // whenever that lowers the total and the order is allowed, until nothing improves. The best result wins.
  const byId = new Map(stops.map((s) => [s.id, s]));
  const starts: T[][] = [[...stops]];
  for (const seed of seeds) {
    if (seed.length !== stops.length || seed[0] !== first!.id || !seed.every((id) => byId.has(id))) continue;
    const order = seed.map((id) => byId.get(id)!);
    if (allowed(seed)) starts.push(order);
  }
  for (const start of starts) {
    let order = start;
    let orderCost = routeCost(order, cost);
    const consider = (next: T[]) => {
      const c = routeCost(next, cost);
      if (c < orderCost - 1e-6 && allowed(next.map((s) => s.id))) {
        order = next;
        orderCost = c;
        return true;
      }
      return false;
    };
    let improved = true;
    for (let pass = 0; improved && pass < 50; pass++) {
      improved = false;
      for (let i = 1; i < order.length - 1; i++) {
        for (let j = i + 1; j < order.length; j++) {
          if (consider([...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)])) improved = true;
        }
      }
      for (let i = 1; i < order.length; i++) {
        for (let j = 1; j < order.length; j++) {
          if (i === j) continue;
          const without = [...order.slice(0, i), ...order.slice(i + 1)];
          if (consider([...without.slice(0, j), order[i]!, ...without.slice(j)])) improved = true;
        }
      }
    }
    if (orderCost < best.cost - 1e-6) best = { ids: order.map((s) => s.id), cost: orderCost };
  }
  return { ...best, currentCost };
}

/** The order with the least straight-line distance. */
export function bestOrder(stops: readonly OrderStop[], allowed: (ids: string[]) => boolean = () => true): OrderResult {
  const r = bestOrderBy(stops, distanceKm, allowed);
  return { ids: r.ids, km: r.cost, currentKm: r.currentCost };
}

/** A stored link between two cities, as the travel matrix endpoint returns it (one per direction and mode). */
export interface MatrixLink extends KnownLink {
  from: string;
  to: string;
}

export interface TravelTime {
  minutes: number;
  source: "stored" | "estimate" | "distance";
}

/**
 * Door-to-door minutes between every pair of places, the way the group would
 * most likely go (travelOptions' recommended option, which balances time and
 * money): stored links where the trip has them (either direction) replace the
 * estimate for their mode.
 */
export function travelTimes(places: readonly PlaceFacts[], links: readonly MatrixLink[]): (fromCode: string, toCode: string) => TravelTime | null {
  const byCode = new Map(places.map((p) => [p.code, p]));
  const linksFor = new Map<string, KnownLink[]>();
  for (const l of links) {
    const key = [l.from, l.to].sort().join(">");
    const list = linksFor.get(key) ?? [];
    // Keep one link per mode for an undirected pair.
    if (!list.some((x) => x.mode === l.mode)) list.push(l);
    linksFor.set(key, list);
  }
  const memo = new Map<string, TravelTime | null>();
  return (fromCode, toCode) => {
    if (fromCode === toCode) return { minutes: 0, source: "stored" };
    const key = [fromCode, toCode].sort().join(">");
    if (memo.has(key)) return memo.get(key)!;
    const a = byCode.get(fromCode);
    const b = byCode.get(toCode);
    let result: TravelTime | null = null;
    if (a && b) {
      const best = travelOptions(a, b, linksFor.get(key) ?? [])[0];
      // No known way (a place whose airports and stations the trip doesn't list): price it as a flight from a
      // nearby airport, with two extra hours to get there, rather than as free or impossibly slow.
      result = best
        ? { minutes: best.minutes, source: best.source }
        : { minutes: Math.round(120 + 175 + (distanceKm(a, b) / 750) * 60), source: "distance" };
    }
    memo.set(key, result);
    return result;
  };
}

/**
 * The order with the least door-to-door travel time, using travelTimes for
 * stops whose city it knows and straight-line distance (at 60 km/h) for the
 * rest. Also reports kilometres, so the app can say both.
 */
export function bestOrderByTime(
  stops: readonly OrderStop[],
  time: (fromCode: string, toCode: string) => TravelTime | null,
  allowed: (ids: string[]) => boolean = () => true,
): TimedOrderResult {
  const minutesBetween = (a: OrderStop, b: OrderStop) => {
    const t = a.code && b.code ? time(a.code, b.code) : null;
    return t ? t.minutes : (distanceKm(a, b) / 60) * 60;
  };
  // The shortest-distance order is a good place to start looking too.
  const r = bestOrderBy(stops, minutesBetween, allowed, [bestOrderBy(stops, distanceKm, allowed).ids]);
  const byId = new Map(stops.map((s) => [s.id, s]));
  const ordered = r.ids.map((id) => byId.get(id)!);
  let storedLegs = 0;
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1]!;
    const b = ordered[i]!;
    if (a.code && b.code && time(a.code, b.code)?.source === "stored") storedLegs++;
  }
  return {
    ids: r.ids,
    minutes: Math.round(r.cost),
    currentMinutes: Math.round(r.currentCost),
    km: routeKm(ordered),
    currentKm: routeKm(stops),
    storedLegs,
  };
}
