# Overnight run, 2026-12-19: much more content for every city

The aim was to generate and curate much more content for every city. Before this run, a new trip got its ideas
only from a live Wikidata lookup, and the deep catalogue covered only the catalogue trip's cities. Now every city in
the seed list has a curated starting list of things to do and places to stay. So do 135 more destinations from the
world list. Every place in those lists was checked against Overture Maps.

Everything is on the branch `claude/modest-fermi-mkmhrb`, in draft pull request #134.

## In numbers

| | |
|---|---|
| Cities with a picks file | 343 (all 208 seed cities and 135 world-list destinations) |
| Picks (things to do) | 6,890, of which 794 are day trips up to 200 km out |
| Found in Overture Maps | 6,044 (6,044_PCT), 511 of them matched by a reviewer after the automatic check missed them |
| Picks with a local-language name | 3,553 |
| Neighbourhoods to stay in | 1,244 new areas: 735 merged into `seed/areas.json` (57 → 792), the rest in the world-list cities' picks files |
| Mix | culture 41%, nature 26%, food 19%, other 10%, sport 2%, tech 1% |

## What was built

**Picks** ([docs/picks.md](picks.md)). A file per city in `seed/picks/<CODE>.json` holds 15–25 things to do and 3–5
neighbourhoods to stay in. Each pick has a title, a local-language name where one is known, a category from the
taxonomy, a 50–160 character summary, time needed, best time of day, indoor or outdoor, price level, who it suits,
a rough cost in CAD, a maps search string and a pin. The first time a route visits a city, its picks join the trip as
catalogue ideas. That covers every city in the seed list and the world list, not only the catalogue trip's. Every
summary carries the label "Picked and written by AI for Gadaboo's starter list; check details before you go".
Places the live Wikidata lookup would also add are skipped. The Data page lists picks as a source (MIT), with
Overture (CDLA-Permissive-2.0) for the picks matched to an Overture place. `PICKS=off` turns them off.

**The check against Overture** (`pnpm picks:verify`, `pipelines/src/gadaboo_data/picks_verify.py`). Reads Overture
places from the public S3 release (2026-12-16.0) and matches each pick by name similarity near its pin: ≥ 0.92
anywhere within 2.5 km (5 km for day trips), or ≥ 0.8 within 800 m. A match moves the pin to Overture's and records
the place id, name, distance and score, with the author's pin kept. `--suggest` lists the three closest names for
each pick it missed.

**Review of the misses.** Reviewers went through every missed pick in every city. For each one they took a
suggestion that was clearly the same place (marked `reviewed: true`), corrected a pin known to be wrong, or kept
the pick. Streets, walks, viewpoints, beaches and boat trips often have no place record, so those stayed unmatched.
Suggestions that were something inside or named after the place were turned down: a café, a gate, a car park, a
branch in another district. No pick was found to be closed or made up.

**Areas.** 735 new neighbourhoods were merged into `seed/areas.json` with `pnpm picks:merge-areas`. They reach the
graph through a new explorer migration marker and the setup planner's area list. World-list cities keep their
areas in their picks files, and the planner reads them from there.

**Checks.** `seed/validate-seed.mjs` checks every picks file: fields, categories, summary length and banned
phrases, distance from the city (the city's radius, or 200 km for a day trip), and unique area ids. It reports
"Seed data is consistent."

## Commits

| Commit | What |
|---|---|
| `aab19ea` | Picks format, loader into trip ideas, Overture check, docs, first cities |
| `8b63034`, `d3dc09a`, `1d3e608` | Picks for every seed city |
| `25eef82` | Review of the first misses (Japan, Western Europe, the US) |
| `e526191` | 735 neighbourhoods merged into `seed/areas.json` |
| `4461701` | Stay pipeline tests pinned to a frozen copy of the areas (they failed in CI after the merge) |
| `0b2fc27` … `88b04bb` | 135 world-list destinations in ten batches |
| `9db210a`, `2e9ae2a`, `1ed808b`, `80ff231`, `c25cd24`, `d0248a0` | Overture matches pinned |
| `bdc3c6d` … `c72e989` and after | Reviews of the picks the automatic check missed |
| `c680115` | 13 more picks for the thinnest cities |
| this commit | Smoke tests run with picks off, this report, README |

## Tests

- `pnpm lint`, `pnpm typecheck` and `pnpm test` (rules, contracts, web) pass.
- The API integration suite passed in full (1,198 tests) before the areas merge. `test/picks.test.ts` (8 tests) and
  the explorer, sample-route and setup suites pass after it.
- Pipeline: ruff passes; the picks tests (8) and the stay and bundle tests pass. In this container the tests that
  need DuckDB extensions can't download them; CI runs those.
- Playwright smoke tests: the run on `8b63034` failed because the catalogue specs count the fixture bundle, and
  the picks added more places to that trip. The smoke API now runs with `PICKS=off`. Run locally against FalkorDB with the real seed after that change: 156 passed, 4 skipped.

## What is left

- **Thin cities:** eight cities still have fewer than 15 picks: Kashgar 11, Komodo 11, Pakse 11, Zhangye 11, Sorong 12,
  Siargao 14, Iguaçu 14, Urumqi 14. The authors left them short rather than add places they couldn't pin.
- **Food is thinner than the target** (about a quarter) in several smaller cities in Africa, Central Asia and the
  Pacific, for the same reason.
- **Places that changed recently** are left out or flagged: Asheville after Hurricane Helene, Mandalay after the
  2025 earthquake, and museums closed for renovation. These need checking again over time.
- **Spot checks a person should do**, from the reviewers' notes:
  - Xianggong Hill near Yangshuo: an Overture place of that name sits 7.5 km from the pin.
  - Sky Stadium in Wellington: Overture calls it "Hnry Stadium"; the title is unchanged.
  - Kargeen Caffe in Muscat: moved 5.5 km to the Madinat Qaboos record.
  - Pins in Chinese cities can be about 500 m off, from the GCJ-02 offset.
- **Day-trip reach:** Zhangjiajie's Wulingyuan is about 26 km out. It is a day-trip pick, but a larger city radius
  would let an area sit there.
- **The world-list cities' areas** live only in their picks files, because those cities aren't in
  `seed/cities.json`. Merging them into `areas.json` would need those cities in the seed list first.
