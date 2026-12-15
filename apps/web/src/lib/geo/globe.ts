import { isLand } from "./map";

/**
 * The geometry behind the welcome page's globe: points on a unit sphere, the camera that turns it to face a place,
 * the perspective that puts it on screen, and the great-circle legs of a route lifted off the surface.
 *
 * A place (lon, lat) sits on the sphere at x = cos(lat)·sin(lon), y = sin(lat), z = cos(lat)·cos(lon), so the
 * meridian 0 faces the viewer (+z) before any turn. The camera looks down −z from (0, 0, dist).
 */

export type Vec3 = [number, number, number];
/** A 3×3 rotation, row-major. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

const RAD = Math.PI / 180;
export const EARTH_KM = 6371;

export const clamp = (v: number, min = 0, max = 1) => Math.min(max, Math.max(min, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Where v sits between a and b, clamped to 0–1: the unit every scroll beat is written in. */
export const range = (v: number, a: number, b: number) => clamp((v - a) / (b - a));
export const smoothstep = (t: number) => t * t * (3 - 2 * t);
export const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export function toVec(lon: number, lat: number): Vec3 {
  const la = lat * RAD;
  const lo = lon * RAD;
  return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
}

export function toLonLat(v: Vec3): { lon: number; lat: number } {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return { lon: Math.atan2(v[0], v[2]) / RAD, lat: Math.asin(clamp(v[1] / n, -1, 1)) / RAD };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/** The angle between two unit vectors, in radians. */
export const angleBetween = (a: Vec3, b: Vec3) => Math.acos(clamp(dot(a, b), -1, 1));

/** The point a fraction t of the way along the great circle from a to b. */
export function slerp(a: Vec3, b: Vec3, t: number): Vec3 {
  const w = angleBetween(a, b);
  if (w < 1e-6) return a;
  const s = Math.sin(w);
  const ka = Math.sin((1 - t) * w) / s;
  const kb = Math.sin(t * w) / s;
  return [a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb];
}

/** Great-circle distance between two places, in km. */
export const distanceKm = (a: Vec3, b: Vec3) => angleBetween(a, b) * EARTH_KM;

/** The shortest signed turn from one longitude to another, in degrees (−180 to 180). */
export function lonDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/**
 * The turn that brings (lon, lat) to face the viewer, then rolls the picture by `roll` degrees:
 * Rz(roll) · Rx(lat) · Ry(−lon).
 */
export function faceMatrix(lon: number, lat: number, roll = 0): Mat3 {
  const cy = Math.cos(-lon * RAD);
  const sy = Math.sin(-lon * RAD);
  const cx = Math.cos(lat * RAD);
  const sx = Math.sin(lat * RAD);
  const cz = Math.cos(roll * RAD);
  const sz = Math.sin(roll * RAD);
  // Rx · Ry
  const a: Mat3 = [cy, 0, sy, sx * sy, cx, -sx * cy, -cx * sy, sx, cx * cy];
  // Rz · (Rx · Ry)
  return [
    cz * a[0] - sz * a[3],
    cz * a[1] - sz * a[4],
    cz * a[2] - sz * a[5],
    sz * a[0] + cz * a[3],
    sz * a[1] + cz * a[4],
    sz * a[2] + cz * a[5],
    a[6],
    a[7],
    a[8],
  ];
}

export function rotate(m: Mat3, v: Vec3): Vec3 {
  return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
}

/** The same rotation laid out column by column, the way WebGL reads a mat3. */
export const columnMajor = (m: Mat3) => new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);

/** Where the globe is on screen: its centre, the radius of its outline in pixels, and how far away the camera is. */
export type Lens = { cx: number; cy: number; radius: number; dist: number };

/**
 * How much the front of the globe is magnified relative to its outline: a sphere seen from `dist` radii away shows
 * an outline of sqrt((d − 1)/(d + 1)) of the radius its nearest point is drawn at.
 */
export const outlineRatio = (dist: number) => Math.sqrt((dist - 1) / (dist + 1));

/** A turned point on screen, in the lens's pixels, with its depth factor (1 at the nearest point of the sphere). */
export function project(p: Vec3, lens: Lens): { x: number; y: number; k: number } {
  const k = (lens.dist - 1) / (lens.dist - p[2]);
  const r = lens.radius / outlineRatio(lens.dist);
  return { x: lens.cx + p[0] * r * k, y: lens.cy - p[1] * r * k, k };
}

/** Whether a turned point (on the sphere or lifted above it) is hidden behind the sphere from the camera. */
export function hidden(p: Vec3, dist: number): boolean {
  // The ray from the camera C = (0, 0, dist) to p; does it hit the unit sphere before it gets there?
  const d: Vec3 = [p[0], p[1], p[2] - dist];
  const dd = dot(d, d);
  const cd = dist * d[2];
  const disc = cd * cd - dd * (dist * dist - 1);
  if (disc <= 0) return false;
  const t = (-cd - Math.sqrt(disc)) / dd;
  return t > 0 && t < 1 - 1e-4;
}

/** The z (after turning) beyond which a point on the sphere faces the camera. */
export const horizonZ = (dist: number) => 1 / dist;

/**
 * Land as evenly spread points on the sphere (a Fibonacci lattice, kept where the half-degree land grid says land).
 * `n` is the count over the whole sphere; about 29% of them are land.
 */
export function landPoints(n: number): Float32Array {
  const out: number[] = [];
  landPointsRange(n, 0, n, out);
  return new Float32Array(out);
}

/** Lattice points `from` to `to` (of `n`) that fall on land, appended to `out` as x, y, z: a slice of `landPoints`. */
export function landPointsRange(n: number, from: number, to: number, out: number[]): void {
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = from; i < Math.min(n, to); i++) {
    const y = 1 - ((i + 0.5) / n) * 2;
    const r = Math.sqrt(1 - y * y);
    const th = golden * i;
    const x = Math.sin(th) * r;
    const z = Math.cos(th) * r;
    const { lon, lat } = toLonLat([x, y, z]);
    if (isLand(lon, lat)) out.push(x, y, z);
  }
}

/**
 * How high a leg rises off the globe at its middle, in globe radii: flights arc, the ground hugs the surface. A long
 * haul rises no higher than a flight of about 3,500 km, so an ocean crossing doesn't tower over the map.
 */
export function legLift(mode: string | undefined, angle: number): number {
  if (!mode || mode === "flight") return 0.035 + Math.min(angle, 0.55) * 0.3;
  return 0.006;
}

/** Points along a leg from a to b, lifted into an arc: `steps + 1` vectors, the first at a and the last at b. */
export function legArc(a: Vec3, b: Vec3, mode: string | undefined, steps = 64): Vec3[] {
  const lift = legLift(mode, angleBetween(a, b));
  const out: Vec3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    out.push(scale(slerp(a, b, t), 1 + lift * Math.sin(Math.PI * t)));
  }
  return out;
}
