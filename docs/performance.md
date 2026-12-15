# Performance: the route editor

The spec asked for a nights change to show on screen in under 100 ms on a 20-stop route. The quality suite
(`apps/web/e2e/quality.spec.ts`) times it from the click to the new number in the DOM, on the shared 11-stop trip
(which has bookings, anchors and flight prices) and on a 20-stop route it builds for the test.

| Build | 11 stops | 20 stops | Test fails above |
|---|---|---|---|
| Production (`next build`, what CI runs) | 17 ms | 21 ms | 100 ms |
| Development server (`next dev`) | ~160 ms | ~80 ms | 400 ms |

Measured on 2026-11-28 in a cloud container with headless Chromium; a phone will be slower, but the production
figures leave a wide margin. The work on each change is the shared rules module (dates, checks, anchors, budget) in
the browser, which is fast enough that no memoisation of the stop cards was needed.

## Bundle size

| Route editor JavaScript (gzipped, all chunks) | Before | After |
|---|---|---|
| `/trips/[tripId]/routes/[routeId]` | 345 KB | 272 KB |

What changed:

- **h3-js (about 200 KB) left the route editor.** `lib/stay.ts` imported one map-bounds helper from
  `lib/stay-cells.ts`, which pulls in h3-js for the Map tab's hexagons. The bounds helpers moved to `lib/bbox.ts`
  (re-exported from `stay-cells.ts`), so only the Map tab loads h3-js.
- **The activity and hotel drawers load when opened** (`next/dynamic`), not with the page. The one-line stay summary
  on each stop card moved to `components/stay-summary.tsx` so the page doesn't import the drawer for it.

The map (MapLibre), the trip assistant panel and the graph explorer were already loaded on demand.

To look again: `NEXT_DIST_DIR=.next-perf pnpm --filter @gadaboo/web exec next build` prints First Load JS per route;
`.next-perf/app-build-manifest.json` lists each route's chunks.
