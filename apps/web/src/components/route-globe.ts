import {
  clamp,
  columnMajor,
  faceMatrix,
  hidden,
  horizonZ,
  landPointsRange,
  legArc,
  outlineRatio,
  project,
  rotate,
  toVec,
  type Lens,
  type Mat3,
  type Vec3,
} from "@/lib/geo/globe";

/**
 * The welcome page's globe, a seat-back map turned into a planet: the navy body, a thin rim of sky and a dashed
 * flight ring underneath (2D); the land as tens of thousands of pale dots that warm to the pass's orange round each
 * stop (WebGL2, or a lighter 2D fallback); and the route, the stops and the plane on top (2D). It keeps no loop of
 * its own: the page calls `draw` from its one animation frame.
 */

export type GlobeStop = {
  code: string;
  name: string;
  lon: number;
  lat: number;
  /** How the leg into this stop travels (flight, hsr, train, road, boat). */
  mode?: string;
  /** False when the leg into this stop isn't booked yet: it draws dashed. Unset draws solid. */
  booked?: boolean;
  /** False to draw no dot or label, for a stop that repeats another (home, at the end of a round trip). */
  label?: boolean;
};

/** Everything one frame needs, worked out by the page from the scroll. */
export type GlobeFrame = {
  /** The place facing the viewer, and the picture's roll, in degrees. */
  lon: number;
  lat: number;
  roll: number;
  /** Centre as fractions of the canvas, and the outline's radius as a fraction of its shorter side. */
  cx: number;
  cy: number;
  radius: number;
  /** How much of the route is drawn: 0 none, 1 the first leg, up to the number of legs. */
  drawn: number;
  /** How lit each stop is, 0–1. */
  lit: number[];
  /** How strongly the whole route shows as a faint ghost, 0–1. */
  ghost: number;
  /** Seconds, for the slow ambient motion (frozen under reduced motion). */
  time: number;
  /** The stop picked out with a steady ring, if any. */
  focus?: number;
};

/** How many stops can warm the land round them. */
const MAX_GLOW = 32;

/** Line colours, the same as the route map's on the navy board: flights sky, rail green, roads and boats sand. */
const MODE_COLOR: Record<string, string> = {
  flight: "#8cb8ff",
  hsr: "#5cc28e",
  maglev: "#5cc28e",
  train: "#5cc28e",
  road: "#e9c46a",
  boat: "#e9c46a",
};
const colorOf = (mode?: string) => MODE_COLOR[mode ?? "flight"] ?? "#8cb8ff";
/** The pass's colours: navy board, sunrise orange. */
const NAVY = "#1f2b4d";
const ORANGE = "#f7941d";
const DIST = 3.4;

const VERT = `#version 300 es
in vec3 aPos;
uniform mat3 uRot;
uniform vec2 uCenter;
uniform float uScale;
uniform float uDist;
uniform vec2 uView;
uniform float uSize;
uniform float uTime;
uniform float uScan;
uniform vec3 uStops[32];
uniform float uLit[32];
uniform int uCount;
out float vAlpha;
out vec3 vColor;
void main() {
  vec3 p = uRot * aPos;
  float k = (uDist - 1.0) / (uDist - p.z);
  vec2 s = uCenter + vec2(p.x, -p.y) * uScale * k;
  gl_Position = vec4(s.x / uView.x * 2.0 - 1.0, 1.0 - s.y / uView.y * 2.0, 0.0, 1.0);
  float horizon = 1.0 / uDist;
  float front = smoothstep(horizon - 0.03, horizon + 0.22, p.z);
  float glow = 0.0;
  for (int i = 0; i < 32; i++) {
    if (i >= uCount) break;
    glow = max(glow, uLit[i] * smoothstep(0.9986, 0.99997, dot(aPos, uStops[i])));
  }
  float seed = fract(sin(dot(aPos.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float twinkle = 0.88 + 0.12 * sin(uTime * 1.6 + seed * 40.0);
  float lon = atan(aPos.x, aPos.z);
  float off = mod(lon - uScan + 3.14159265, 6.2831853) - 3.14159265;
  float band = exp(-off * off * 40.0);
  vec3 base = vec3(0.71, 0.74, 0.83);
  vec3 sky = vec3(0.55, 0.72, 1.0);
  vec3 orange = vec3(0.97, 0.58, 0.11);
  vec3 col = mix(base, sky, band * 0.7);
  col = mix(col, orange, clamp(glow * 1.5, 0.0, 1.0));
  vColor = col;
  vAlpha = mix(0.05, (0.5 + 0.3 * band + 0.6 * glow) * twinkle, front);
  gl_PointSize = uSize * k * (1.0 + glow * 0.6) * mix(0.65, 1.0, front);
}`;

const FRAG = `#version 300 es
precision mediump float;
in float vAlpha;
in vec3 vColor;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = length(d);
  if (r > 0.5) discard;
  float a = smoothstep(0.5, 0.2, r) * vAlpha;
  outColor = vec4(vColor * a, a);
}`;

type Gl = {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  buf: WebGLBuffer | null;
  count: number;
  u: Record<string, WebGLUniformLocation | null>;
};

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
}

function setupGl(canvas: HTMLCanvasElement, points: Float32Array): Gl | null {
  const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, alpha: true });
  if (!gl) return null;
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  // The program keeps what it needs; the shaders themselves can go.
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  const names = ["uRot", "uCenter", "uScale", "uDist", "uView", "uSize", "uTime", "uScan", "uStops", "uLit", "uCount"];
  const u = Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(prog, n)]));
  return { gl, prog, buf, count: points.length / 3, u };
}

/** The land lattice, built once per page load and kept for a remount (signing out and back, say). */
const landCache = new Map<number, Float32Array>();
/** Lattice points worked through per idle slice: a few milliseconds of work. */
const LAND_SLICE = 12_000;

/** Runs `fn` when the browser is idle, or soon, where it has no idle callback; returns a cancel. */
function whenIdle(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(fn, { timeout: 200 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, 16);
  return () => window.clearTimeout(id);
}

/** A few hundred stars, placed once. */
const STARS = Array.from({ length: 220 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(i * 127.1 + n * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  return { x: r(1), y: r(2), size: r(3) < 0.9 ? 0.8 : 1.4, a: 0.12 + r(4) * 0.3, phase: r(5) * 6.28 };
});

export class RouteGlobe {
  private back: CanvasRenderingContext2D;
  private front: CanvasRenderingContext2D;
  private glCanvas: HTMLCanvasElement;
  private gl: Gl | null = null;
  /** The land, empty until `loadLand` has built it. */
  private points: Float32Array = new Float32Array(0);
  private cancelLand: (() => void) | null = null;
  private changes = 0;
  private onLost = (e: Event) => {
    // Keep the right to restore it, and draw the land in 2D until then.
    e.preventDefault();
    this.gl = null;
    this.changes++;
  };
  private onRestored = () => {
    if (this.points.length) this.gl = setupGl(this.glCanvas, this.points);
    this.gl?.gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    this.changes++;
  };
  private stops: GlobeStop[] = [];
  private stopVecs: Vec3[] = [];
  private legs: Vec3[][] = [];
  /** Where each stop was drawn last frame, in CSS pixels, for `stopAt`. */
  private spots: { x: number; y: number; hid: boolean }[] = [];
  private w = 0;
  private h = 0;
  private dpr = 1;
  private mono = "monospace";
  private plane = new Path2D("M10 0c0-.9-.7-1.4-1.5-1.4H4L-1.4-8h-2.4l2.7 6.6h-4.6l-1.8-2.4h-1.8L-8.4 0l-1.1 3.8h1.8l1.8-2.4h4.6L-3.8 8h2.4L4 1.4h4.5C9.3 1.4 10 .9 10 0z");

  constructor(back: HTMLCanvasElement, glCanvas: HTMLCanvasElement, front: HTMLCanvasElement, stops: GlobeStop[]) {
    const backCtx = back.getContext("2d");
    const frontCtx = front.getContext("2d");
    // Without a 2D canvas there is no globe to draw: say so here, where the page can fall back.
    if (!backCtx || !frontCtx) throw new Error("No 2D canvas");
    this.back = backCtx;
    this.front = frontCtx;
    this.glCanvas = glCanvas;
    glCanvas.addEventListener("webglcontextlost", this.onLost);
    glCanvas.addEventListener("webglcontextrestored", this.onRestored);
    this.setStops(stops);
    const family = getComputedStyle(document.documentElement).getPropertyValue("--font-plex-mono").trim();
    if (family) this.mono = `${family}, monospace`;
  }

  /**
   * Builds the land in idle slices, so the page answers taps while it works, then hands it to the graphics card. A
   * denser lattice on a big screen, where the globe is drawn larger. Until it is done the globe has no land.
   */
  loadLand() {
    const n = window.innerWidth < 700 ? 90_000 : 150_000;
    const cached = landCache.get(n);
    if (cached) return this.setLand(cached);
    const out: number[] = [];
    let i = 0;
    const slice = () => {
      landPointsRange(n, i, i + LAND_SLICE, out);
      i += LAND_SLICE;
      if (i < n) {
        this.cancelLand = whenIdle(slice);
        return;
      }
      this.cancelLand = null;
      const points = new Float32Array(out);
      landCache.set(n, points);
      this.setLand(points);
    };
    this.cancelLand = whenIdle(slice);
  }

  private setLand(points: Float32Array) {
    this.points = points;
    this.gl = setupGl(this.glCanvas, points);
    this.gl?.gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    this.changes++;
  }

  /** Goes up whenever the picture would change for a reason other than the frame: land loaded, a resize, a lost context. */
  get revision() {
    return this.changes;
  }

  /** Stops any land still being built and gives back what the graphics card holds. */
  dispose() {
    this.cancelLand?.();
    this.cancelLand = null;
    this.glCanvas.removeEventListener("webglcontextlost", this.onLost);
    this.glCanvas.removeEventListener("webglcontextrestored", this.onRestored);
    if (this.gl && !this.gl.gl.isContextLost()) {
      this.gl.gl.deleteBuffer(this.gl.buf);
      this.gl.gl.deleteProgram(this.gl.prog);
    }
    this.gl = null;
  }

  /** Swaps in new stops (the route changed) and keeps everything else: the land, the size, the graphics card's copy. */
  setStops(stops: GlobeStop[]) {
    this.stops = stops;
    this.stopVecs = stops.map((s) => toVec(s.lon, s.lat));
    this.legs = stops.slice(1).map((s, i) => legArc(this.stopVecs[i]!, this.stopVecs[i + 1]!, s.mode));
    this.spots = [];
    this.changes++;
  }

  /** The stop drawn nearest a point on the canvas (CSS pixels), within reach of a finger, or -1. */
  stopAt(x: number, y: number, reach = 22): number {
    let best = -1;
    let bestD = reach * reach;
    this.spots.forEach((s, i) => {
      if (s.hid || this.stops[i]?.label === false) return;
      const d = (s.x - x) ** 2 + (s.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  /** Whether the land is drawn by the graphics card (false: the lighter 2D fallback). */
  get accelerated() {
    return this.gl !== null;
  }

  resize(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const c of [this.back.canvas, this.glCanvas, this.front.canvas]) {
      c.width = Math.round(w * this.dpr);
      c.height = Math.round(h * this.dpr);
    }
    this.gl?.gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    this.changes++;
  }

  draw(f: GlobeFrame) {
    if (!this.w || !this.h) return;
    const m = faceMatrix(f.lon, f.lat, f.roll);
    const lens: Lens = { cx: f.cx * this.w, cy: f.cy * this.h, radius: f.radius * Math.min(this.w, this.h), dist: DIST };
    this.drawBack(f, lens, m);
    if (this.gl) this.drawLandGl(f, lens, m);
    else this.drawLand2d(f, lens, m);
    this.drawFront(f, lens, m);
  }

  /** A few faint stars, a thin rim of sky, the navy body, its graticule, and the far half of the flight ring. */
  private drawBack(f: GlobeFrame, lens: Lens, m: Mat3) {
    const c = this.back;
    const { w, h } = this;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    // Stars drift a little against the turn of the globe.
    for (const s of STARS) {
      const x = (((s.x * w - f.lon * 1.4) % w) + w) % w;
      const y = (((s.y * h + f.lat * 1.2) % h) + h) % h;
      c.globalAlpha = s.a * (0.75 + 0.25 * Math.sin(f.time * 1.3 + s.phase));
      c.fillStyle = "#ffffff";
      c.fillRect(x, y, s.size, s.size);
    }
    c.globalAlpha = 1;
    const { cx, cy, radius: r } = lens;
    // A thin rim of sky round the planet, and the first light of a sunrise welling up from below on the right.
    let g = c.createRadialGradient(cx, cy, r * 0.97, cx, cy, r * 1.16);
    g.addColorStop(0, "rgba(140,184,255,0.32)");
    g.addColorStop(0.35, "rgba(140,184,255,0.1)");
    g.addColorStop(1, "rgba(140,184,255,0)");
    c.fillStyle = g;
    c.fillRect(cx - r * 1.2, cy - r * 1.2, r * 2.4, r * 2.4);
    g = c.createRadialGradient(cx + r * 0.45, cy + r * 0.7, r * 0.2, cx + r * 0.45, cy + r * 0.7, r * 1.3);
    g.addColorStop(0, "rgba(247,148,29,0.13)");
    g.addColorStop(1, "rgba(247,148,29,0)");
    c.fillStyle = g;
    c.fillRect(cx - r * 1.2, cy - r * 0.8, r * 3, r * 3);
    // The body: the pass's navy, lit from the upper left.
    g = c.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
    g.addColorStop(0, "#33457a");
    g.addColorStop(0.65, "#22305a");
    g.addColorStop(1, "#18223f");
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fill();
    // Graticule every 15°, the near side only.
    c.lineWidth = 1;
    c.strokeStyle = "rgba(255,255,255,0.07)";
    c.beginPath();
    for (let lat = -75; lat <= 75; lat += 15) this.line(c, lens, m, (t) => toVec(t * 360 - 180, lat), 120);
    for (let lon = -180; lon < 180; lon += 15) this.line(c, lens, m, (t) => toVec(lon, t * 160 - 80), 60);
    c.stroke();
    this.ring(c, f, lens, "far");
  }

  /** Strokes the near-side runs of a curve on the sphere into the current path. */
  private line(c: CanvasRenderingContext2D, lens: Lens, m: Mat3, at: (t: number) => Vec3, steps: number) {
    const hz = horizonZ(lens.dist);
    let down = false;
    for (let i = 0; i <= steps; i++) {
      const p = rotate(m, at(i / steps));
      if (p[2] < hz) {
        down = false;
        continue;
      }
      const s = project(p, lens);
      if (down) c.lineTo(s.x, s.y);
      else c.moveTo(s.x, s.y);
      down = true;
    }
  }

  /** A tilted, dashed flight ring round the globe with an orange dot riding it; its far half passes behind. */
  private ring(c: CanvasRenderingContext2D, f: GlobeFrame, lens: Lens, half: "far" | "near") {
    const { cx, cy, radius: r } = lens;
    const rx = r * 1.32;
    const ry = r * 0.3;
    const tilt = -0.26;
    const [a0, a1] = half === "far" ? [Math.PI, Math.PI * 2] : [0, Math.PI];
    c.save();
    c.translate(cx, cy);
    c.rotate(tilt);
    c.lineWidth = 1;
    c.setLineDash([2, 7]);
    c.lineDashOffset = -f.time * 14;
    c.strokeStyle = half === "far" ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.4)";
    c.beginPath();
    c.ellipse(0, 0, rx, ry, 0, a0, a1);
    c.stroke();
    c.setLineDash([]);
    const sat = (f.time * 0.22) % (Math.PI * 2);
    const onFar = sat > Math.PI;
    if ((half === "far") === onFar) {
      const x = Math.cos(sat) * rx;
      const y = Math.sin(sat) * ry;
      c.fillStyle = ORANGE;
      c.beginPath();
      c.arc(x, y, 3, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  }

  private drawLandGl(f: GlobeFrame, lens: Lens, m: Mat3) {
    const { gl, u, count } = this.gl!;
    const d = this.dpr;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix3fv(u.uRot!, false, columnMajor(m));
    gl.uniform2f(u.uCenter!, lens.cx * d, lens.cy * d);
    gl.uniform1f(u.uScale!, (lens.radius / outlineRatio(lens.dist)) * d);
    gl.uniform1f(u.uDist!, lens.dist);
    gl.uniform2f(u.uView!, this.w * d, this.h * d);
    // Dots grow with the globe, so a close-up reads as a dot-matrix screen rather than dust.
    gl.uniform1f(u.uSize!, clamp(lens.radius * 0.0085, 2.2, 5.2) * d);
    gl.uniform1f(u.uTime!, f.time);
    gl.uniform1f(u.uScan!, f.time * 0.35);
    const n = Math.min(MAX_GLOW, this.stopVecs.length);
    const stops = new Float32Array(MAX_GLOW * 3);
    const lit = new Float32Array(MAX_GLOW);
    for (let i = 0; i < n; i++) {
      stops.set(this.stopVecs[i]!, i * 3);
      lit[i] = f.lit[i] ?? 0;
    }
    gl.uniform3fv(u.uStops!, stops);
    gl.uniform1fv(u.uLit!, lit);
    gl.uniform1i(u.uCount!, n);
    gl.drawArrays(gl.POINTS, 0, count);
  }

  /** Without WebGL2: the near-side land dots only, every other one, as plain squares. */
  private drawLand2d(f: GlobeFrame, lens: Lens, m: Mat3) {
    const c = this.back;
    const hz = horizonZ(lens.dist);
    const size = clamp(lens.radius * 0.005, 1, 4);
    c.fillStyle = "rgba(180,189,212,0.5)";
    const pts = this.points;
    for (let i = 0; i < pts.length; i += 6) {
      const p = rotate(m, [pts[i]!, pts[i + 1]!, pts[i + 2]!]);
      if (p[2] < hz) continue;
      const s = project(p, lens);
      if (s.x < -4 || s.y < -4 || s.x > this.w + 4 || s.y > this.h + 4) continue;
      c.fillRect(s.x, s.y, size, size);
    }
  }

  /** The route: a faint ghost of all of it, the drawn part in light, the traveller at its head, and the stops. */
  private drawFront(f: GlobeFrame, lens: Lens, m: Mat3) {
    const c = this.front;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    c.lineCap = "round";
    c.lineJoin = "round";
    const screen = (v: Vec3) => {
      const p = rotate(m, v);
      return { ...project(p, lens), hid: hidden(p, lens.dist) };
    };
    const legs = this.legs.map((arc) => arc.map(screen));
    // The ghost of the whole route, dashed.
    if (f.ghost > 0) {
      c.setLineDash([3, 5]);
      c.lineWidth = 1.2;
      legs.forEach((pts, i) => {
        c.strokeStyle = colorOf(this.stops[i + 1]!.mode);
        c.globalAlpha = 0.32 * f.ghost;
        this.polyline(c, pts, 0, 1);
      });
      c.setLineDash([]);
      c.globalAlpha = 1;
    }
    // The drawn part, in its mode's colour, over a navy casing so it stands off the dots.
    let head: { x: number; y: number; angle: number; hid: boolean; mode?: string } | null = null;
    legs.forEach((pts, i) => {
      const t = clamp(f.drawn - i);
      if (t <= 0) return;
      const mode = this.stops[i + 1]!.mode;
      const col = colorOf(mode);
      const width = mode === "flight" || !mode ? 2.4 : 3.2;
      // A leg not booked yet draws in dashes.
      if (this.stops[i + 1]!.booked === false) c.setLineDash([7, 6]);
      c.strokeStyle = "rgba(24,34,63,0.7)";
      c.lineWidth = width + 3;
      this.polyline(c, pts, 0, t);
      c.strokeStyle = col;
      c.lineWidth = width;
      this.polyline(c, pts, 0, t);
      c.setLineDash([]);
      if (t < 1) {
        const at = t * (pts.length - 1);
        const j = Math.min(pts.length - 2, Math.floor(at));
        const a = pts[j]!;
        const b = pts[j + 1]!;
        const u = at - j;
        head = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, angle: Math.atan2(b.y - a.y, b.x - a.x), hid: a.hid, mode };
      }
    });
    // Stops: white dots (the first in orange), an orange ring pulsing once lit, the code beside it (on the left when
    // another stop crowds its right).
    const spots = this.stopVecs.map(screen);
    this.spots = spots;
    // The picked stop: a steady orange ring under its dot.
    const fs = f.focus !== undefined ? spots[f.focus] : undefined;
    if (fs && !fs.hid) {
      c.fillStyle = "rgba(247,148,29,0.18)";
      c.strokeStyle = ORANGE;
      c.lineWidth = 2;
      c.beginPath();
      c.arc(fs.x, fs.y, 12, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    }
    spots.forEach((s, i) => {
      if (s.hid || this.stops[i]!.label === false) return;
      const lit = f.lit[i] ?? 0;
      const ghost = 0.35 * f.ghost;
      const a = Math.max(lit, ghost);
      if (a <= 0.01) return;
      c.globalAlpha = a;
      if (lit > 0.5) {
        const pulse = (f.time * 0.6 + i * 0.37) % 1;
        c.strokeStyle = ORANGE;
        c.lineWidth = 1.4;
        c.globalAlpha = lit * (1 - pulse) * 0.9;
        c.beginPath();
        c.arc(s.x, s.y, 4 + pulse * 18, 0, Math.PI * 2);
        c.stroke();
        c.globalAlpha = a;
      }
      c.fillStyle = i === 0 ? ORANGE : "#ffffff";
      c.strokeStyle = NAVY;
      c.lineWidth = 2;
      c.beginPath();
      c.arc(s.x, s.y, lit > 0.5 ? 4 : 2.6, 0, Math.PI * 2);
      c.stroke();
      c.fill();
      if (lit > 0.2) {
        c.font = `600 11px ${this.mono}`;
        c.lineWidth = 3.5;
        c.strokeStyle = NAVY;
        const label = this.stops[i]!.code;
        const crowded = spots.some((o, j) => j !== i && !o.hid && o.x - s.x > 0 && o.x - s.x < 44 && Math.abs(o.y - s.y) < 16);
        c.textAlign = crowded ? "right" : "left";
        const lx = crowded ? s.x - 8 : s.x + 8;
        const ly = crowded ? s.y + 14 : s.y - 7;
        c.strokeText(label, lx, ly);
        c.fillStyle = "#ffffff";
        c.fillText(label, lx, ly);
        c.textAlign = "left";
      }
      c.globalAlpha = 1;
    });
    // The traveller: a plane on a flight, a bead on the ground, in an orange ring.
    const hd = head as { x: number; y: number; angle: number; hid: boolean; mode?: string } | null;
    if (hd && !hd.hid) {
      c.save();
      c.translate(hd.x, hd.y);
      c.fillStyle = "rgba(31,43,77,0.85)";
      c.strokeStyle = ORANGE;
      c.lineWidth = 1.6;
      c.beginPath();
      c.arc(0, 0, 13, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.rotate(hd.angle);
      c.fillStyle = "#ffffff";
      if (!hd.mode || hd.mode === "flight") {
        c.scale(0.8, 0.8);
        c.fill(this.plane);
      } else {
        c.beginPath();
        c.arc(0, 0, 3.4, 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }
    this.ring(c, f, lens, "near");
    // A clean white limb.
    c.strokeStyle = "rgba(255,255,255,0.3)";
    c.lineWidth = 1;
    c.beginPath();
    c.arc(lens.cx, lens.cy, lens.radius, 0, Math.PI * 2);
    c.stroke();
  }

  /** Strokes points[from..to] (as fractions of the run), lifting the pen wherever the curve is behind the globe. */
  private polyline(c: CanvasRenderingContext2D, pts: { x: number; y: number; hid: boolean }[], from: number, to: number) {
    const last = pts.length - 1;
    const end = to * last;
    c.beginPath();
    let down = false;
    for (let i = Math.floor(from * last); i <= Math.ceil(end); i++) {
      const p = pts[Math.min(i, last)]!;
      let x = p.x;
      let y = p.y;
      if (i > end) {
        // The last piece stops part-way to its next point.
        const prev = pts[i - 1]!;
        const u = end - (i - 1);
        x = prev.x + (p.x - prev.x) * u;
        y = prev.y + (p.y - prev.y) * u;
      }
      if (p.hid) {
        down = false;
        continue;
      }
      if (down) c.lineTo(x, y);
      else c.moveTo(x, y);
      down = true;
    }
    c.stroke();
  }
}
