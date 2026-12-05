import { LAND_RLE } from "./land-data";

/**
 * The geometry behind the night map: which half-degree cells are land, a flat
 * projection fitted around a route, and the arcs drawn between its stops.
 */

const STEP = 0.5;
const NORTH = 80;
const COLS = 720;
const ROWS = 280;

let grid: Uint8Array | null = null;

function landGrid(): Uint8Array {
  if (grid) return grid;
  const out = new Uint8Array(COLS * ROWS);
  LAND_RLE.split("|").forEach((row, y) => {
    let x = 0;
    let land = false;
    for (const run of row.split(".")) {
      const n = parseInt(run, 36);
      if (land) out.fill(1, y * COLS + x, y * COLS + x + n);
      x += n;
      land = !land;
    }
  });
  grid = out;
  return out;
}

/** Whether a point is on land, to the nearest half degree; 80°N to 60°S. */
export function isLand(lon: number, lat: number): boolean {
  const y = Math.floor((NORTH - lat) / STEP);
  if (y < 0 || y >= ROWS) return false;
  const x = Math.floor((((lon + 180) % 360) + 360) % 360 / STEP);
  return landGrid()[y * COLS + x] === 1;
}

export type LonLat = { lon: number; lat: number };
export type Point = { x: number; y: number };

export type Projection = {
  project: (p: LonLat) => Point;
  unproject: (p: Point) => LonLat;
  /** Pixels per degree of longitude. */
  scale: number;
};

/**
 * An equirectangular projection, squeezed by the cosine of the middle
 * latitude so shapes look right there, fitted so every point sits inside the
 * box with some padding. A single point (or a tight cluster) still gets a
 * sensible area around it.
 */
export function fitProjection(
  points: LonLat[],
  width: number,
  height: number,
  opts: { pad?: number; minSpanDeg?: number; insetTop?: number; insetBottom?: number } = {},
): Projection {
  const pad = opts.pad ?? 0.14;
  const minSpan = opts.minSpanDeg ?? 8;
  const pts = points.length ? points : [{ lon: 120, lat: 25 }];
  let w = Math.min(...pts.map((p) => p.lon));
  let e = Math.max(...pts.map((p) => p.lon));
  let s = Math.min(...pts.map((p) => p.lat));
  let n = Math.max(...pts.map((p) => p.lat));
  const midLat = (s + n) / 2;
  const k = Math.max(0.35, Math.cos((midLat * Math.PI) / 180));
  if ((e - w) * k < minSpan) {
    const c = (e + w) / 2;
    w = c - minSpan / k / 2;
    e = c + minSpan / k / 2;
  }
  if (n - s < minSpan * 0.6) {
    const c = (n + s) / 2;
    s = c - minSpan * 0.3;
    n = c + minSpan * 0.3;
  }
  // Room kept clear at the top and bottom for text laid over the map.
  const top = opts.insetTop ?? 0;
  const boxH = Math.max(40, height - top - (opts.insetBottom ?? 0));
  const innerW = width * (1 - pad * 2);
  const innerH = boxH * (1 - pad * 2);
  const scale = Math.min(innerW / ((e - w) * k), innerH / (n - s)) * k;
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  return {
    scale,
    project: ({ lon, lat }) => ({ x: width / 2 + (lon - cx) * scale, y: top + boxH / 2 - (lat - cy) * (scale / k) }),
    unproject: ({ x, y }) => ({ lon: cx + (x - width / 2) / scale, lat: cy - (y - top - boxH / 2) / (scale / k) }),
  };
}

/**
 * The land as a grid of dots, evenly spaced on screen. Dots near a stop are
 * brighter, like a city's lights seen from the air.
 */
export function landDots(proj: Projection, width: number, height: number, spacing: number, lights: Point[] = []): { x: number; y: number; glow: number }[] {
  const dots: { x: number; y: number; glow: number }[] = [];
  const reach = spacing * 9;
  for (let y = spacing / 2; y < height; y += spacing) {
    for (let x = spacing / 2; x < width; x += spacing) {
      const { lon, lat } = proj.unproject({ x, y });
      if (!isLand(lon, lat)) continue;
      let glow = 0;
      for (const l of lights) {
        const d = Math.hypot(l.x - x, l.y - y);
        if (d < reach) glow = Math.max(glow, 1 - d / reach);
      }
      dots.push({ x, y, glow });
    }
  }
  return dots;
}

/**
 * A curved path from one stop to the next: flights arc high, trains and roads
 * bend gently. Always bows the same way along the direction of travel, so a
 * there-and-back trip draws two arcs instead of one line twice.
 */
export function arcPath(a: Point, b: Point, mode: string): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const bow = mode === "flight" ? 0.22 : mode === "boat" ? 0.14 : 0.08;
  const h = Math.min(len * bow, 90);
  // Perpendicular, to the left of travel; on screen that keeps most arcs bulging upwards.
  const cx = (a.x + b.x) / 2 + (dy / len) * h;
  const cy = (a.y + b.y) / 2 - (dx / len) * h;
  return `M${r(a.x)} ${r(a.y)} Q${r(cx)} ${r(cy)} ${r(b.x)} ${r(b.y)}`;
}

const r = (n: number) => Math.round(n * 10) / 10;

/**
 * Which stops get a label: each one far enough from those already labelled,
 * the first and last always. Labels go above unless the stop is near the top.
 */
export function labelPlan(points: Point[], minGap = 30): { show: boolean; above: boolean }[] {
  const last = points.length - 1;
  // The start and the end are always labelled; the rest where there's room.
  const placed: Point[] = [points[0], points[last]].filter((p): p is Point => Boolean(p));
  return points.map((p, i) => {
    const edge = i === 0 || i === last;
    const show = edge || placed.every((q) => Math.hypot(q.x - p.x, q.y - p.y) >= minGap);
    if (show && !edge) placed.push(p);
    return { show, above: p.y > 34 };
  });
}

const numbers = (d: string) => d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];

/** Like arcPath, but always bulging up the screen, whichever way it runs. For a single arc shown on its own. */
export function arcOver(a: Point, b: Point, mode: string): string {
  if (b.x >= a.x) return arcPath(a, b, mode);
  // The same curve drawn the other way bulges up; keep its control point and run it from a to b.
  const [, , cx, cy] = numbers(arcPath(b, a, mode));
  return `M${r(a.x)} ${r(a.y)} Q${cx} ${cy} ${r(b.x)} ${r(b.y)}`;
}

/** The length of an arcPath curve in pixels (the curve is a quadratic, measured in short straight steps). */
export function arcLength(d: string, steps = 24): number {
  const [ax, ay, cx, cy, bx, by] = numbers(d);
  if (ax == null || ay == null || cx == null || cy == null || bx == null || by == null) return 0;
  let len = 0;
  let px = ax;
  let py = ay;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * ax + 2 * u * t * cx + t * t * bx;
    const y = u * u * ay + 2 * u * t * cy + t * t * by;
    len += Math.hypot(x - px, y - py);
    px = x;
    py = y;
  }
  return len;
}

/**
 * Where each leg starts along the whole route, as a share of its length: one
 * entry per leg, the first 0. Something moving along the joined legs at a
 * steady speed is on leg i from cuts[i] until cuts[i + 1] (or 1).
 */
export function legCuts(paths: string[]): number[] {
  const lengths = paths.map((d) => arcLength(d));
  const total = lengths.reduce((a, b) => a + b, 0);
  if (!total) return paths.map((_, i) => i / Math.max(1, paths.length));
  let run = 0;
  return lengths.map((l) => {
    const at = run / total;
    run += l;
    return at;
  });
}

/** A longitude moved by whole turns to sit within half a turn of `ref`, so a hop across the Pacific stays one hop on a flat map. */
export function nearLon(lon: number, ref: number): number {
  let out = lon;
  while (out - ref > 180) out -= 360;
  while (out - ref < -180) out += 360;
  return out;
}

export type VehicleKind = "plane" | "train" | "bus" | "ferry";

/** What travels a leg on the map: a plane for flights, a train for every kind of rail, a bus for road, a ferry for boats. */
export function vehicleKind(mode: string | null | undefined): VehicleKind {
  if (mode === "hsr" || mode === "train" || mode === "maglev") return "train";
  if (mode === "road") return "bus";
  if (mode === "boat") return "ferry";
  return "plane";
}

/**
 * When one kind of vehicle shows during a lap of the route: the `values` and
 * `keyTimes` of a stepped opacity animation (1 on the legs it travels, 0 on
 * the others), with neighbouring legs of the same answer merged.
 */
export function vehicleSteps(kinds: VehicleKind[], cuts: number[], kind: VehicleKind): { values: string; keyTimes: string } {
  const values: number[] = [];
  const times: number[] = [];
  kinds.forEach((k, i) => {
    const v = k === kind ? 1 : 0;
    if (values.length && values[values.length - 1] === v) return;
    values.push(v);
    times.push(i === 0 ? 0 : Math.min(1, Math.max(0, cuts[i] ?? 0)));
  });
  if (!values.length) return { values: "0;0", keyTimes: "0;1" };
  // End on 1 with the last value held, so a single-value list is still a valid animation.
  values.push(values[values.length - 1]!);
  times.push(1);
  return { values: values.join(";"), keyTimes: times.map((t) => Math.round(t * 10000) / 10000).join(";") };
}
