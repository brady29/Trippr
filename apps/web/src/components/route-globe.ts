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
 * The welcome page's globe, and the trip's: a dark body under a starfield, a thin rim of sky and a dashed flight ring underneath (2D);
 * the Earth itself, NASA's Blue Marble photo wrapped round the sphere, lit from the upper left, its oceans catching
 * the light and the ground warming to the pass's orange round each stop (WebGL2; without it, pale dots in 2D); and
 * the route, the stops and the plane on top (2D). It keeps no loop of its own: the page calls `draw` from its one
 * animation frame.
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

/** Line colours, the same as the route map's on the black board: flights sky, rail green, roads and boats sand. */
const MODE_COLOR: Record<string, string> = {
  flight: "#8cb8ff",
  hsr: "#5cc28e",
  maglev: "#5cc28e",
  train: "#5cc28e",
  road: "#e9c46a",
  boat: "#e9c46a",
};
const colorOf = (mode?: string) => MODE_COLOR[mode ?? "flight"] ?? "#8cb8ff";
/** The page's colours: near-black ink, sunrise orange. */
const INK = "#0a0a0a";
const ORANGE = "#f7941d";
const DIST = 3.4;

/** The photo, in three sizes: a small one that shows at once, then the sharpest the screen and graphics card can use. */
const EARTH = { small: "/earth/earth-2048.webp", mid: "/earth/earth-4096.webp", large: "/earth/earth-8192.webp" };

/** One square round the globe; the fragment shader finds the sphere under each pixel and paints it. */
const VERT = `#version 300 es
in vec2 aCorner;
uniform vec2 uCenter;
uniform float uReach;
uniform vec2 uView;
void main() {
  vec2 s = uCenter + aCorner * uReach;
  gl_Position = vec4(s.x / uView.x * 2.0 - 1.0, 1.0 - s.y / uView.y * 2.0, 0.0, 1.0);
}`;

/**
 * Casts a ray from the eye (on the z axis, `uDist` from the centre, the same lens as `project`) through the pixel to
 * the sphere, turns the hit back into longitude and latitude, and reads the photo there. Then, lightly, so the photo
 * stays true: soft daylight from the upper left, a faint glint on the oceans and a thin sky-blue limb. And the old
 * animations: the land twinkling, the scan band sweeping round, and the ground turning orange round each lit stop.
 */
const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uEarth;
uniform mat3 uRot;
uniform vec2 uCenter;
uniform float uScale;
uniform float uDist;
uniform float uRadius;
uniform vec2 uView;
uniform float uTime;
uniform float uScan;
uniform vec3 uStops[32];
uniform float uLit[32];
uniform int uCount;
out vec4 outColor;
float hash(vec2 c) {
  return fract(sin(dot(c, vec2(12.9898, 78.233))) * 43758.5453);
}
// Each cell of a 0.6° grid flickers at its own pace (as each land dot did), blended smoothly across cells. The grid's
// 600 columns wrap at the date line so no seam shows there.
float twinkle(float lon, float lat) {
  vec2 g = vec2(lon, lat) * (180.0 / 3.14159265) / 0.6;
  vec2 i = floor(g);
  vec2 f = fract(g);
  f = f * f * (3.0 - 2.0 * f);
  float x0 = mod(i.x, 600.0), x1 = mod(i.x + 1.0, 600.0);
  float a = sin(uTime * 1.6 + hash(vec2(x0, i.y)) * 40.0);
  float b = sin(uTime * 1.6 + hash(vec2(x1, i.y)) * 40.0);
  float c = sin(uTime * 1.6 + hash(vec2(x0, i.y + 1.0)) * 40.0);
  float d = sin(uTime * 1.6 + hash(vec2(x1, i.y + 1.0)) * 40.0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  vec2 s = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y) - uCenter;
  // Everything below runs for every pixel of the square (no discard), so the texture gradients stay defined; pixels
  // off the sphere come out fully transparent.
  float edge = clamp(uRadius - length(s) + 0.5, 0.0, 1.0);
  float f = uScale * (uDist - 1.0);
  vec3 d = vec3(s.x / f, -s.y / f, -1.0);
  float dd = dot(d, d);
  float disc = max(uDist * uDist - dd * (uDist * uDist - 1.0), 0.0);
  float t = (uDist - sqrt(disc)) / dd;
  vec3 p = normalize(vec3(0.0, 0.0, uDist) + t * d);
  vec3 n = transpose(uRot) * p;
  float lon = atan(n.x, n.z);
  float lat = asin(clamp(n.y, -1.0, 1.0));
  vec2 uv = vec2(lon / 6.2831853 + 0.5, 0.5 - lat / 3.14159265);
  // The photo's edges meet at the date line, where u jumps from 1 to 0: take each gradient from whichever of two
  // wraps doesn't jump, so no seam of blurred pixels runs down the Pacific.
  float u2 = fract(uv.x + 0.5);
  float ax = dFdx(uv.x), bx = dFdx(u2), ay = dFdy(uv.x), by = dFdy(u2);
  vec2 gx = vec2(abs(ax) < abs(bx) ? ax : bx, dFdx(uv.y));
  vec2 gy = vec2(abs(ay) < abs(by) ? ay : by, dFdy(uv.y));
  vec3 photo = textureGrad(uEarth, uv, gx, gy).rgb;
  float water = smoothstep(0.04, 0.16, photo.b - max(photo.r, photo.g));
  vec3 view = normalize(vec3(0.0, 0.0, uDist) - p);
  vec3 sun = normalize(vec3(-0.45, 0.5, 0.75));
  float day = smoothstep(-0.4, 0.6, dot(p, sun));
  vec3 col = photo * (0.6 + 0.45 * day);
  col = mix(col, vec3(0.094, 0.133, 0.247), (1.0 - day) * 0.18);
  col += vec3(1.0, 0.93, 0.82) * pow(max(dot(p, normalize(sun + view)), 0.0), 80.0) * 0.22 * water * day;
  col *= 1.0 + 0.07 * twinkle(lon, lat) * (1.0 - water);
  vec3 sky = vec3(0.55, 0.72, 1.0);
  float off = mod(lon - uScan + 3.14159265, 6.2831853) - 3.14159265;
  float band = exp(-off * off * 40.0);
  col = mix(col, col * 1.3 + sky * 0.2, band);
  col += sky * pow(1.0 - max(dot(p, view), 0.0), 3.0) * 0.35;
  float glow = 0.0;
  for (int i = 0; i < 32; i++) {
    if (i >= uCount) break;
    glow = max(glow, uLit[i] * smoothstep(0.9986, 0.99997, dot(n, uStops[i])));
  }
  float luma = dot(photo, vec3(0.3, 0.59, 0.11));
  col = mix(col, vec3(0.97, 0.58, 0.11) * (0.8 + 0.6 * luma), clamp(glow * 1.5, 0.0, 1.0) * 0.85);
  outColor = vec4(col * edge, edge);
}`;

type Gl = {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  buf: WebGLBuffer | null;
  tex: WebGLTexture | null;
  /** Whether the photo is on the card yet; until it is, the dark body shows. */
  ready: boolean;
  u: Record<string, WebGLUniformLocation | null>;
};

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
}

function setupGl(canvas: HTMLCanvasElement): Gl | null {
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
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aCorner");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture();
  const names = ["uEarth", "uRot", "uCenter", "uReach", "uScale", "uDist", "uRadius", "uView", "uTime", "uScan", "uStops", "uLit", "uCount"];
  const u = Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(prog, n)]));
  gl.uniform1i(u.uEarth!, 0);
  return { gl, prog, buf, tex, ready: false, u };
}

/** Puts a photo on the graphics card, mipmapped, with as much anisotropic filtering as it offers for the poles and limb. */
function upload(g: Gl, img: ImageBitmap) {
  const { gl } = g;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g.tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number));
  g.ready = true;
}

/** The 2D fallback's land lattice, built once per page load and kept for a remount (signing out and back, say). */
const landCache = new Map<number, Float32Array>();
/** Lattice points worked through per idle slice: a few milliseconds of work. */
const LAND_SLICE = 12_000;

/** Runs `fn` when the browser is idle, or soon, where it has no idle callback; returns a cancel. */
export function whenIdle(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(fn, { timeout: 200 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, 16);
  return () => window.clearTimeout(id);
}

/**
 * Whether this is a phone or tablet, whose browser has far less graphics memory to spare than a computer's. iPads
 * call themselves Macs, but a Mac has no touch screen. (A touch-screen laptop's pointer can read as "coarse", so the
 * pointer media query can't tell them apart.)
 */
function handheld(): boolean {
  const ua = navigator.userAgent;
  return /Android|iPhone|iPad|iPod|Mobi/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** Whether the connection is slow, or the person asked to save data (where the browser says). */
function lightLink(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return Boolean(c?.saveData) || /(^|-)(2g|3g)$/.test(c?.effectiveType ?? "");
}

/**
 * The starfield, placed once: near stars drift faster than far ones as the camera turns and dives, so the sky has
 * depth. A third of them crowd a faint diagonal band like the Milky Way. Mostly dim white points, a few brighter,
 * and some faintly blue or warm as real stars are.
 */
const STARS = Array.from({ length: 760 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(i * 127.1 + n * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const depth = r(6) < 0.6 ? 0.35 : r(6) < 0.9 ? 0.7 : 1;
  let x = r(1);
  let y = r(2);
  if (r(7) < 0.33) {
    // In the band: along a line across the sky, scattered either side of it.
    const along = r(1);
    const off = (r(8) + r(9) + r(10) - 1.5) * 0.12;
    x = along;
    y = (0.85 - along * 0.7 + off + 1) % 1;
  }
  const bright = r(3) > 0.97;
  const tint = r(11);
  const color = tint < 0.12 ? "#cfe0ff" : tint > 0.93 ? "#ffe6c7" : "#ffffff";
  return {
    x,
    y,
    depth,
    size: bright ? 1.7 : depth === 1 ? 1.2 : 0.8,
    a: bright ? 0.85 : (0.18 + r(4) * 0.45) * (0.55 + depth * 0.45),
    phase: r(5) * 6.28,
    color,
  };
});

export class RouteGlobe {
  private back: CanvasRenderingContext2D;
  private front: CanvasRenderingContext2D;
  private glCanvas: HTMLCanvasElement;
  private gl: Gl | null = null;
  /** The sharpest photo on the card so far, fetched again (from the browser's cache) after a lost context. */
  private earthSrc: string | null = null;
  /** Stops the photo on its way, if any: its download, or its wait for an idle moment to go on the card. */
  private cancelPhoto: (() => void) | null = null;
  /** The 2D land dots: built where there is no WebGL2, or once the graphics card's context is lost. */
  private points: Float32Array = new Float32Array(0);
  private cancelLand: (() => void) | null = null;
  private changes = 0;
  private onLost = (e: Event) => {
    // Keep the right to restore it, and draw the land as 2D dots until then (or for good, if it never comes back).
    e.preventDefault();
    this.gl = null;
    this.cancelPhoto?.();
    this.cancelPhoto = null;
    if (!this.points.length) this.loadDots();
    this.changes++;
  };
  private onRestored = () => {
    this.gl = setupGl(this.glCanvas);
    this.gl?.gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    if (this.gl && this.earthSrc) this.fetchPhoto(this.earthSrc);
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
    const family = getComputedStyle(document.documentElement).getPropertyValue("--font-chivo-mono").trim();
    if (family) this.mono = `${family}, monospace`;
  }

  /**
   * Puts the Earth on the globe: the small photo first, so there's a planet within a moment, then the sharpest one
   * the device should hold: 8K on a computer, 4K on a phone or tablet or for a `light` backdrop (an 8K photo takes
   * about 180 MB of graphics memory, and a phone's browser drops the whole context when short of it). Without WebGL2
   * it builds the pale land
   * dots instead, in idle slices so the page answers taps while it works. Until either is ready the body is plain dark grey.
   */
  loadLand({ light = false }: { light?: boolean } = {}) {
    this.gl = setupGl(this.glCanvas);
    if (!this.gl) return this.loadDots();
    const { gl } = this.gl;
    gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    // `light`: a backdrop, never zoomed in on (the welcome page). 4K at most, and the small photo alone on a slow or
    // data-saving connection: the 8K photo is nearly 2 MB, more than the rest of the page together.
    const sharp = light ? (max >= 4096 && !lightLink() ? EARTH.mid : null) : max >= 8192 && !handheld() ? EARTH.large : max >= 4096 ? EARTH.mid : null;
    this.fetchPhoto(EARTH.small, () => {
      if (sharp) this.fetchPhoto(sharp);
    });
  }

  /**
   * Downloads a photo and decodes it off the main thread, then waits for an idle moment to put it on the graphics
   * card, so a big upload doesn't land in the middle of a scroll. The decoded copy is let go once it's on the card.
   * `after` runs once it's there, or once it failed.
   */
  private fetchPhoto(src: string, after?: () => void) {
    this.cancelPhoto?.();
    const ctl = new AbortController();
    let cancelIdle: (() => void) | null = null;
    let bitmap: ImageBitmap | null = null;
    const cancel = () => {
      ctl.abort();
      cancelIdle?.();
      bitmap?.close();
    };
    this.cancelPhoto = cancel;
    const finish = () => {
      if (this.cancelPhoto === cancel) this.cancelPhoto = null;
      after?.();
    };
    fetch(src, { signal: ctl.signal })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${r.status}`))))
      .then((blob) => createImageBitmap(blob))
      .then((bmp) => {
        if (ctl.signal.aborted) return bmp.close();
        bitmap = bmp;
        cancelIdle = whenIdle(() => {
          bitmap = null;
          if (this.gl && !this.gl.gl.isContextLost()) {
            upload(this.gl, bmp);
            this.earthSrc = src;
            this.changes++;
          }
          bmp.close();
          finish();
        });
      })
      .catch(() => {
        if (!ctl.signal.aborted) finish();
      });
  }

  private loadDots() {
    const n = window.innerWidth < 700 ? 90_000 : 150_000;
    const cached = landCache.get(n);
    if (cached) return this.setDots(cached);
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
      this.setDots(points);
    };
    this.cancelLand = whenIdle(slice);
  }

  private setDots(points: Float32Array) {
    this.points = points;
    this.changes++;
  }

  /** Goes up whenever the picture would change for a reason other than the frame: land loaded, a resize, a lost context. */
  get revision() {
    return this.changes;
  }

  /** Stops any photo still loading or land still being built, and gives back what the graphics card holds. */
  dispose() {
    this.cancelLand?.();
    this.cancelLand = null;
    this.cancelPhoto?.();
    this.cancelPhoto = null;
    this.earthSrc = null;
    this.glCanvas.removeEventListener("webglcontextlost", this.onLost);
    this.glCanvas.removeEventListener("webglcontextrestored", this.onRestored);
    if (this.gl && !this.gl.gl.isContextLost()) {
      this.gl.gl.deleteTexture(this.gl.tex);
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
    this.drawBack(f, lens);
    if (this.gl) this.drawLandGl(f, lens, m);
    if (!this.gl?.ready) this.drawLand2d(f, lens, m);
    this.drawFront(f, lens, m);
  }

  /** The starfield, a thin rim of sky, the body, and the far half of the flight ring. */
  private drawBack(f: GlobeFrame, lens: Lens) {
    const c = this.back;
    const { w, h } = this;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    // The Milky Way: a soft, wide glow along the band, under the stars.
    c.save();
    c.translate(w / 2, h / 2);
    c.rotate(-Math.atan2(0.7 * h, w));
    const band = c.createLinearGradient(0, -h * 0.22, 0, h * 0.22);
    band.addColorStop(0, "rgba(200,210,255,0)");
    band.addColorStop(0.5, "rgba(200,210,255,0.045)");
    band.addColorStop(1, "rgba(200,210,255,0)");
    c.fillStyle = band;
    c.fillRect(-w, -h * 0.22, w * 2, h * 0.44);
    c.restore();
    // Stars drift against the turn of the globe, the near ones most; the dive spreads them out a little.
    const zoom = 1 + Math.min(1.2, Math.max(0, lens.radius / Math.min(w, h) - 0.3)) * 0.12;
    for (const s of STARS) {
      const px = (((s.x * w - f.lon * 2.2 * s.depth) % w) + w) % w;
      const py = (((s.y * h + f.lat * 1.8 * s.depth) % h) + h) % h;
      const k = 1 + (zoom - 1) * s.depth;
      const x = w / 2 + (px - w / 2) * k;
      const y = h / 2 + (py - h / 2) * k;
      c.globalAlpha = s.a * (0.8 + 0.2 * Math.sin(f.time * 1.1 + s.phase));
      c.fillStyle = s.color;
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
    // The body, under the photo of the Earth (and all there is of it without one): deep grey, lit from the upper left.
    g = c.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
    g.addColorStop(0, "#2c2f36");
    g.addColorStop(0.65, "#17191d");
    g.addColorStop(1, "#0b0c0e");
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fill();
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
    const { gl, u, ready } = this.gl!;
    const d = this.dpr;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!ready) return;
    gl.uniformMatrix3fv(u.uRot!, false, columnMajor(m));
    gl.uniform2f(u.uCenter!, lens.cx * d, lens.cy * d);
    gl.uniform1f(u.uReach!, lens.radius * d + 2);
    gl.uniform1f(u.uScale!, (lens.radius / outlineRatio(lens.dist)) * d);
    gl.uniform1f(u.uDist!, lens.dist);
    gl.uniform1f(u.uRadius!, lens.radius * d);
    gl.uniform2f(u.uView!, this.w * d, this.h * d);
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
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Without WebGL2, or while its context is lost: the near-side land dots only, every other one, as plain squares. */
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
    // Graticule every 15°, the near side only, faint over the land.
    c.lineWidth = 1;
    c.strokeStyle = "rgba(255,255,255,0.08)";
    c.beginPath();
    for (let lat = -75; lat <= 75; lat += 15) this.line(c, lens, m, (t) => toVec(t * 360 - 180, lat), 120);
    for (let lon = -180; lon < 180; lon += 15) this.line(c, lens, m, (t) => toVec(lon, t * 160 - 80), 60);
    c.stroke();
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
    // The drawn part, in its mode's colour, over a dark casing so it stands off the map.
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
      c.strokeStyle = INK;
      c.lineWidth = 2;
      c.beginPath();
      c.arc(s.x, s.y, lit > 0.5 ? 4 : 2.6, 0, Math.PI * 2);
      c.stroke();
      c.fill();
      if (lit > 0.2) {
        c.font = `600 11px ${this.mono}`;
        c.lineWidth = 3.5;
        c.strokeStyle = INK;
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
