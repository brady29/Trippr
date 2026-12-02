/** Map bounds for the stay endpoints, snapped so panning a little reuses the same request. No H3 here: see stay-cells.ts. */
export type Bbox = { minLon: number; minLat: number; maxLon: number; maxLat: number };

export function snapBbox(b: [[number, number], [number, number]]): Bbox {
  const [[west, south], [east, north]] = b;
  const clampLon = (v: number) => Math.min(180, Math.max(-180, v));
  const clampLat = (v: number) => Math.min(90, Math.max(-90, v));
  return {
    minLon: clampLon(Math.floor(west * 10) / 10),
    minLat: clampLat(Math.floor(south * 10) / 10),
    maxLon: clampLon(Math.ceil(east * 10) / 10),
    maxLat: clampLat(Math.ceil(north * 10) / 10),
  };
}

export const bboxParam = (b: Bbox) => [b.minLon, b.minLat, b.maxLon, b.maxLat].map((v) => v.toFixed(1)).join(",");
