# Gadaboo: Trip Graph

[![CI](https://github.com/brady29/gadaboo/actions/workflows/ci.yml/badge.svg)](https://github.com/brady29/gadaboo/actions/workflows/ci.yml)

Gadaboo is a group trip planner built on a graph database, with a data platform behind it: a Python pipeline that merges five open datasets into a catalogue of places, enriches them with an LLM, makes them searchable by meaning, scores where to stay, and loads the result into the live graph without touching anything the group has done.

- **Live app:** https://gadaboo.ca (choose "Look around a sample trip first" for a read-only tour)
- **Live Data page:** https://gadaboo.ca/data (sources, licences, counts, freshness, quality checks)
- **Case study:** [docs/case-study.md](docs/case-study.md): architecture, metrics, costs, and what went wrong

## What it looks like

Screenshots of the read-only public demo (https://gadaboo.ca, choose "Look around a sample trip first").

| | |
|---|---|
| ![Activities page: Kyoto's top ten catalogue places, each with an AI summary labelled as such, visit length, best time of day, and its sources and licences](docs/images/activities.png) | ![Map tab with the Stay prices layer on: hexagons coloured by median nightly price across Tokyo, from Inside Airbnb](docs/images/map-stay-prices.png) |
| **Activities.** The curated catalogue with filters; every AI summary is labelled and every place shows its sources and licences. | **Stay prices.** Median nightly price per hexagon in Tokyo, built from Inside Airbnb listings (5 of the 108 cities have this data). |
| ![Where to stay: the Asakusa area card with a 59 out of 100 stay score broken into value, centrality, walkability, quiet and reviews](docs/images/where-to-stay.png) | ![Suggested for this stop: a catalogue place with the reason Similar to Tsukiji outer market breakfast, which your group planned](docs/images/suggested-for-stop.png) |
| **Where to stay.** A stay score with its parts, price range and a plain-language explanation. | **Suggested for this stop.** Recommendations from the group's votes and plans, each with a reason. |
| ![Data page: the pipeline stages, the latest load and the sources with their licences](docs/images/data-page.png) | |
| **Data.** Sources, licences, counts, freshness and quality checks, public. | |

**Stack.** TypeScript (Next.js 15, Fastify 5, zod), FalkorDB or Neo4j (Cypher), Python 3.12 (uv, DuckDB, Parquet, pydantic, pytest), Gemini (Vertex AI for the app, batch mode for the catalogue), BGE-M3 embeddings with Cloudflare Workers AI for queries, GitHub Actions, Google Cloud Run and Cloud Storage, Vercel.

**Five engineering points, with the numbers** (details and caveats in the [case study](docs/case-study.md)):

1. **Entity resolution at scale.** 6.1 million records from five sources resolved to 5.2 million places, 14.6% confirmed by more than one source; 95.1% precision and 85.0% recall on 383 labelled pairs. The labels were written by the pipeline's author and the threshold was tuned on the same pairs, so these are not independent figures.
2. **Curated, checked and contract-tested.** 8,000 places chosen from 4.7 million eligible, with a per-city budget and a category mix (the raw pool is 76% food; the catalogue is 19%). The bundle carries SHA-256 checksums and fails its own checks before it can be loaded, and the Python and TypeScript schemas are tested against one committed bundle.
3. **An LLM stage chosen by an eval, with a spend cap.** Haiku against Sonnet on 174 labelled places: the same tag F1 (0.86), 100% against 94.8% valid answers, $0.05 against $0.88 per 1,000 places. The full run enriched 7,531 of 8,000 places for about $0.65; 469 places were left without enrichment because answers exceeded the 140-character limit. Every AI summary is labelled in the app, and the bundle is rejected if one is not. (Those figures were measured with Claude models; the stage now runs on Gemini batch mode, and `eval-enrich --models flash-lite,flash` re-runs the same comparison.)
4. **Hybrid semantic search.** BGE-M3 beat the next-cheapest multilingual model by 30% in MRR (0.68 against 0.52) on 89 labelled queries in six languages. Place vectors are computed on a laptop and only the question is embedded in the cloud, so the 512 MiB API never loads a model; a model mismatch is refused, and search falls back to words and to an exact scan when the vector path is unavailable.
5. **An idempotent load job.** Re-running a bundle changes nothing, and it never touches votes, comments, plans, edited titles or hand-placed pins; places nobody used are removed when dropped, the rest are marked "no longer listed". The same integration tests run against FalkorDB and Neo4j in CI.

Not everything is finished or proven: OpenStreetMap covers 2 of 108 cities, Inside Airbnb stay data covers 5, flight price coverage is sparse (cached fares only), and recommendations ("Suggested for this stop") are shipped but were only evaluated offline on simulated groups, where the diversity settings look too strong on real vectors. The case study says so.

---

A shared trip planner backed by a graph database. A group builds several tagged routes for one trip, and every activity they add belongs to a **place**, not a plan, so it shows up in every route that visits that place.

Version one was built for one group's month-long trip. The repository seeds a made-up trip of the same size instead (`seed/`, this repository is public): 11 stops, 39 nights, 4 travellers.

> **The modelling decision in one line:** activities belong to places, not plans. A route is an ordered list of stops; each stop points at a shared city; activities hang off the city. Add "Canton Tower" to Guangzhou once and every route through Guangzhou can plan it.

**Live demo:** https://gadaboo.ca. Choose "Look around a sample trip first" for a read-only tour of a made-up sample trip (`seed/demo-trip.json`): invented people and plans, never a real group's trip.

## What it does

| | Feature | Where |
|---|---|---|
| 1 | Sign-in, invite links, owner / editor / viewer roles | Trip home → Invite friends |
| 2 | Trips and tagged routes: create, duplicate, rename, tag, mark as current | Trip home |
| 3 | Route editor: drag to reorder, inline nights / travel mode / notes, dates recomputed from the trip start; each stop suggests the ideas the group said yes to in Gadaboo Taste, one tap to plan (nothing is planned by itself), and says what its dates are usually like there (highs, lows and rainy days from ten years of Open-Meteo records, with hot, cold and rainy times of year flagged) | `/trips/:id/routes/:routeId` (old `/routes/:id` links redirect) |
| 4 | Shared activity library per city, with planned toggles | Activity drawer, Activities page |
| 5 | Map (solid lines for trains, dashed arcs for flights) and a timeline sized by nights | Route editor |
| 6 | Checks: what each country on the route needs to get in on a Canadian passport (visa-free days, e-visa, visa on arrival, arrival forms), with its source and the date it was checked; days per entry against what the country allows, repeat entries where they matter, policy end dates, fixed-date events, return date | Route editor |
| 7 | Compare two routes: shared and unique stops, nights per country, activities gained or lost | `/trips/:id/compare` |
| 8 | Votes and short comments | Everywhere an activity appears |
| 9 | *Stretch:* pathfinding over stored train and flight links, including "is there a train at all?" | `/trips/:id/paths` |
| 11 | Live updates and presence: friends' edits appear without a refresh, and you can see who else is looking | Everywhere |
| 13 | *Stretch:* export as text and as a calendar (.ics) | Route editor |
| 14 | Graph explorer: the trip as a 2D knowledge graph (Cytoscape) and on a 3D globe, with hotels, areas, stations, airports and legs as nodes | `/trips/:id/graph` |
| 15 | Bookings, in two pages: Booked (every ticket and hotel in one list) and To book (what's still to book), with search links into Trip.com, Google Flights, 12Go, Booking.com, Agoda and Klook filled in with the trip's cities, dates and group size (Agoda and Trip.com hotel searches for the cities whose number on those sites is known) | `/trips/:id/bookings` (Booked), `/trips/:id/to-book` (To book) |
| 16 | Trip inbox: forward a booking confirmation, a TikTok or a receipt (email, photo or Telegram), and Gemini adds the ticket, hotel, activity idea or shared expense to the trip | `/trips/:id/inbox` |
| 17 | Bookings as anchors: booked tickets, hotels and the flight home fix their dates. Changing nights suggests a trade with another stop that keeps every booking, moving a booking has to be chosen on purpose, and every change shows what it did with Undo ([`rules/anchors.ts`](packages/rules/src/anchors.ts), [design notes](docs/redesign/route-builder-anchors.html)) | Route editor |
| 18 | Building help: problems on the stop card with one-click fixes (visa days, events, bookings off their dates, home-by date), Next to book ranked by risk with "Did you book it?", smart add stop (where it fits, nights, the effect on bookings), a pace meter, a compact view, and an assistant that keeps bookings in place | Route editor |
| 19 | Trip setup: a five-step quiz (dates and where you fly from; cities or whole countries, notes, interests, pace and must-dos; a group-size slider and a budget that can be a number per person or for the group, "flexible" or "not sure"; comfort sliders for the flight cabin, stays, food and activities) that hands off to a planner agent. Gemini on Vertex AI chooses cities, nights, neighbourhoods and ideas with tools over the graph and Google Maps grounding; the rules fit the nights to the dates with every must-do on its day, estimate flights in the chosen cabin and check the budget. Progress shows live, a first draft by the rules is on the route within seconds while Gemini refines it, the plan lands on the route, and without a model the built-in rules plan instead ([how](#trip-setup-agent)). Straight after sign-up, when the welcome page was told somewhere to go and a start date, the first trip is made from those answers and the agent starts planning it without the quiz; with less, the quiz opens with them filled in | My trips → Plan a new trip, `/trips/:id/setup` |
| 20 | Gadaboo Taste, full screen: a feed of the ideas you haven't voted on from the whole trip, with a filter for one city, scrolled up and down like a reels feed, each voted up or down from arrows on its left (press your vote again to take it back; the star is Must do), with every photo and clip about the place: the TikTok, YouTube Short or Instagram Reel the group shared, short YouTube videos that name it (with a YouTube key), its Wikidata photo, freely licensed Wikimedia Commons photos found by name, and openly licensed Flickr photos that name it (through Openverse), each credited; swipe sideways to move through them, tap a clip to pause or play it, and turn its sound on; the page behind is held still, so only the feed scrolls; group taste charts built from yes and no counts only, behind a button | `/trips/:id/swipe`, Activities → Group taste |
| 21 | Telegram bot: add it to the group chat and shared reels and links land in the trip's Inbox; it replies with what it added. Off until its token is set | Inbox → Share from Telegram |
| 22 | Trip strip: drag the line between two stops to move nights (booked dates ask first), with weekends, busy holidays, events, booking pins and pace | Route editor header |
| 23 | Free cancellation dates on tickets and hotels: refundable bookings say so, and deadlines top Next to book | Route editor, hotel drawer |
| 24 | Line map: the route as a rail-network diagram, both routes on one map in Compare, and Suggest a better order (least travel, no booking moved) | Route sidebar (Map / Line), Compare |
| 25 | What the trip will cost: an estimate of the whole trip per person and for the group (stays, food, activities, getting around, flights and trains), set by three comfort sliders, with booked and entered prices replacing the model ([how](docs/world-data.md#what-the-trip-will-cost)); a flow from the total to categories to cities; and a budget per person with fixes when over | Route sidebar, trip overview, Compare |
| 26 | Split-flap boards that turn like a real departure board, offline-friendly saving, keyboard-safe dialogs and phone layouts | Everywhere |
| 27 | Places with map pins, a Map tab, a day-by-day itinerary with a private calendar feed, and the Gadaboo agent: a sidebar (expandable to full screen) that answers from the trip, the web and Google Flights, and suggests changes shown before and after, applied only on approval ([spec](docs/places-map-itinerary-assistant-spec.md)) | Map, Itinerary, Gadaboo agent |
| 28 | Shared expenses: who paid what in any currency (the rate to the trip's currency starts at the Bank of Canada's daily average), equal, weighted or exact splits, everyone's balance, the fewest payments that settle up with "Mark as paid", guests who haven't joined yet (merged into their account later), spending by category, a spreadsheet export, and "Record as expense" on every booking | `/trips/:id/expenses` |
| 29 | Daily reminders on Telegram and by email: free cancellation ending, the countdown with what's still to book, fare drops, a morning brief during the trip (today's tickets, tonight's hotel, the plans) and settling up after it. Each nudge goes out once; a quiet day sends nothing | Booked → Daily reminders |
| 30 | Works offline: install it on a phone, "Save for offline" keeps the itinerary, bookings and expenses on the device, the app opens from the saved copy when the API or sign-in can't be reached, and expenses recorded offline wait in an outbox until they can be sent | Trip overview → Offline |
| 31 | Suggest a better order by door-to-door time: stored timetables where the trip has them, estimates for flights, trains, buses and driving otherwise, and the straight line when offline | Route sidebar |
| 32 | Recommendations measured with real groups: "Not for us" on suggestions, and the Data page shows how many suggestions people went on to like or plan, by reason and position | Activity drawer, `/data` |
| 33 | Today: the current route's day as you live it, with tonight's hotel (check-in and check-out), today's tickets with references and seats, the plans in time order and tomorrow at a glance; step day by day; saved for offline with the rest | `/trips/:id/today` (not in the menu) |
| 34 | To-dos before we go: once for the group (book the rail pass, assigned to someone) or for everyone (passport, insurance, eSIM), with due dates, suggestions for the route (China entry, Alipay, a VPN, e-visas, a Japan Rail Pass) and nudges in the daily reminders naming who still has to do them | `/trips/:id/todos` (not in the menu) |
| 35 | The trip on paper: every day of the current route with its tickets (references and seats for editors), hotels and plans in plain black on white, printed or saved as a PDF without the app around it | Itinerary (`/trips/:id/itinerary`, not in the menu) → Print, `/trips/:id/print` |
| 36 | Plan a trip anywhere: about 10,700 more cities in 218 more countries (every city of 50,000 people or more, every capital, and towns with their own airport, from GeoNames) and 2,600 airports with scheduled flights (OurAirports), found by name, code or country without worrying about accents, and any smaller town looked up on OpenStreetMap from the same box; the first time a route goes to a city with hardly any ideas, its best-known sights (museums, temples, parks, landmarks) are looked up on Wikidata and land in Gadaboo Taste with their photos; expenses in any of 155 currencies ([world data](docs/world-data.md)) | Add stop, Swipe, Expenses |
| 37 | A quick guide for new users, in the app and in [docs/user-guide.md](docs/user-guide.md); findings from the [mock user test](docs/user-test-2026-12-05.md) | Menu → Quick guide, `/guide` |
| 38 | Instagram bot: each member links their Instagram once with a code, then sends Reels and posts to Gadaboo's Instagram account with Instagram's own Share button. The caption comes with each one, so the reader knows the place; receipt photos become expenses paid by the sender, and it replies with what it added. Off until the account's token is set ([setup](docs/instagram-bot.md)) | Inbox → Share from Instagram |
| 39 | Starter picks for every city: up to 25 curated things to do and 3–5 neighbourhoods to stay in for each of the 208 seed cities and 135 more destinations (6,890 places, 88% matched to an Overture Maps place), added to a trip's ideas the first time a route visits the city, each summary labelled as written by AI ([how](docs/picks.md), [the run](docs/overnight-2026-12-19-report.md)) | Activities, Gadaboo Taste, Where to stay |

Not built yet: splitting expenses by item on one receipt, and push notifications on the phone itself (reminders go to Telegram and email). The run that added rows 28 to 35 is written up in [docs/overnight-2026-11-28-report.md](docs/overnight-2026-11-28-report.md).

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    W[Next.js app<br/>TanStack Query, MapLibre, dnd-kit]
  end
  subgraph Vercel
    W
  end
  subgraph "Google Cloud"
    A[Fastify API<br/>Cloud Run, zod, JWT]
    S[(Secret Manager)]
    B[(Cloud Storage<br/>weekly export)]
  end
  C[Clerk<br/>sign-in]
  D[(FalkorDB or Neo4j<br/>Cypher)]
  P[Postmark<br/>inbound email]
  AI[Gemini on Vertex AI<br/>inbox, setup, Ask]
  W -- "REST + JWT" --> A
  W -. "session" .-> C
  A -- "verify JWKS" --> C
  A -- "parameterised Cypher<br/>via repository layer" --> D
  S --> A
  P -- "webhook" --> A
  A -- "structured output" --> AI
  D -. "pnpm db:export" .-> B
  GH[GitHub Actions] -- "deploy on merge to main" --> A
  GH --> W
```

The browser never talks to the database. Every read and write goes through the API, which maps the token to a `User` node, checks that user's `MEMBER_OF` role on the trip that owns the resource, and runs parameterised Cypher.

| Layer | Choice |
|---|---|
| Frontend | Next.js 15 (App Router), TypeScript, Tailwind 4, TanStack Query, MapLibre GL JS, dnd-kit. A departure-board look in a "Swiss Rail" palette with night mode, and one left menu, names only, sorted into dropdowns (Overview, Gadaboo Taste, Bookings, Explore), that folds to icons (see [docs/redesign](docs/redesign/gadaboo-redesign-directions.html)) |
| API | Fastify 5 + zod, bundled with tsup, Docker image for Cloud Run |
| Database | FalkorDB (default, local Docker) or Neo4j; one repository layer for both |
| Rules | `packages/rules`: pure TypeScript, shared by the API and the browser |
| Contracts | `packages/contracts`: zod request schemas and response types shared by both apps |
| Auth | Clerk session tokens verified against JWKS; the API also signs its own tokens for local sign-in and the demo |
| AI | Gemini through `@google/genai`: Vertex AI with the service account's credentials in production, the Gemini Developer API with `GEMINI_API_KEY` locally. Optional request features a model turns down (grounding next to function calls, a schema next to tools, thinking levels, Maps) are dropped and retried, so a model swap degrades instead of failing |
| Trip setup | A planner agent: Gemini with four functions over the graph (search places, cities in a country, city details, travel between), Google Maps and Search grounding, and a JSON answer checked with zod; the rules fit the route to the dates. Falls back to the built-in rules when no model is set up or the model fails |
| Inbox | Postmark inbound webhook; Gemini (JSON output, PDFs and photos read natively) turns emails and links into legs, stays and activities, with links looked up through Google Search, Maps and URL context grounding, applied through the API's own routes as the sender |
| Errors | Sentry on the web app and API (optional; off unless a DSN is set), with request bodies, tokens and query strings scrubbed |
| CI/CD | GitHub Actions: lint, typecheck, unit, integration (both databases), e2e, Docker build; deploy on merge to main |

```
apps/api            Fastify service: routes, auth, repositories, Cypher files
  src/repositories/cypher/<aggregate>/*.cypher   every query, with optional *.neo4j / *.falkordb overrides
apps/web            Next.js app: screens, components, Playwright smoke tests
packages/rules      dates, China entries, fixed-date checks (+ Vitest)
packages/contracts  zod schemas and DTOs
db/schema           one migration file per database
seed                a made-up sample trip as JSON; scripts/seed.ts loads it with idempotent MERGE
```

## Graph model

```mermaid
graph LR
  User -- "MEMBER_OF {role}" --> Trip
  User -- "VOTED {value, at}" --> Activity
  User -- WROTE --> Comment -- ON --> Activity
  Invite -- TO --> Trip
  Trip -- HAS_ROUTE --> Route
  Route -- "DERIVED_FROM {at}" --> Route
  Route -- HAS_STOP --> Stop
  Stop -- AT --> City
  Stop -- "PLANS {day}" --> Activity
  Activity -- IN --> City
  Activity -- FOR --> Trip
  Activity -- TAGGED --> Tag
  City -- IN --> Country
  City -- "LINK {mode, minutes, costCad, source, asOf}" --> City
```

- **Stop** belongs to one route and holds the order and nights. The same city can appear twice in a route.
- **City, Country, Tag** are shared by every route. **Activity** is shared by every route in the trip (the library is per trip: `(Activity)-[:FOR]->(Trip)`).
- **Dates are computed, never stored**: trip start plus the nights before each stop. Reordering needs no data migration.
- Duplicating a route copies its stops, re-links them to the same cities and activities, and adds `DERIVED_FROM` for lineage.
- JSON values (`Activity.when`, `Country.visaRule`) are stored as strings, because Neo4j cannot store maps as properties.

## Three queries explained

**1. Shared activities across routes** ([`routes/library.cypher`](apps/api/src/repositories/cypher/routes/library.cypher)). A route reaches activities two ways: `AT → City ← IN` (everything available in that city) and `PLANS` (what this route chose). Because the activity hangs off the city, a new route through Chongqing sees the same list, votes and comments without copying anything:

```cypher
MATCH (t:Trip)-[:HAS_ROUTE]->(r:Route {id: $routeId})-[:HAS_STOP]->(s:Stop)
      -[:AT]->(c:City)<-[:IN]-(a:Activity)-[:FOR]->(t)
OPTIONAL MATCH (s)-[p:PLANS]->(a)
WITH s, c, a, p IS NOT NULL AS planned
OPTIONAL MATCH (:User)-[v:VOTED]->(a)
WITH s, c, a, planned, sum(coalesce(v.value, 0)) AS votes
...
```

Each `OPTIONAL MATCH` is aggregated before the next one, so votes are never multiplied by tags or comments.

**2. Route compare** ([`compare/cities.cypher`](apps/api/src/repositories/cypher/compare/cities.cypher)). Collect each route's distinct cities, then use list comprehensions for shared and unique stops; nights per country is a separate `sum(s.nights)` grouped by country. Activities gained or lost are a set difference of planned activity ids.

**3. Pathfinding** ([`paths/`](apps/api/src/repositories/cypher/paths)). Travel options are `LINK` edges between cities, one per direction and mode, each with its source and date. Fewest hops uses `shortestPath`; the fastest or cheapest path uses FalkorDB's built-in `algo.SPpaths` weighted by `minutes` or `costCad`. "Is there a train at all?" filters on edge mode, which the built-in algorithm cannot do, so it uses a portable bounded search:

```cypher
MATCH p = (a:City {code: $from})-[:LINK*1..6]->(b:City {code: $to})
WHERE all(e IN relationships(p) WHERE size($modes) = 0 OR e.mode IN $modes)
WITH p, reduce(total = 0, e IN relationships(p) | total + coalesce(e.minutes, 0)) AS total
RETURN ... ORDER BY total LIMIT 1
```

## Trade-offs

- **Why a graph.** The core questions are traversals: which activities can this route reach, what do two routes share, how do I get from Xi'an to Hong Kong by train. The schema is also a clean demonstration of the "shared node, route-specific edge" pattern.
- **FalkorDB vs Neo4j.** Both speak Cypher, so one repository layer serves both. FalkorDB runs free in Docker and has built-in weighted shortest paths; AuraDB Free needs no maintenance but pauses after 72 idle hours. The differences are isolated in a few dialect files (`shortestPath` is only allowed in `WITH`/`RETURN` on FalkorDB; constraints use `GRAPH.CONSTRAINT`) and in the adapters (Neo4j integers). **The same API test suite (688 tests: integration against the database, and unit tests) runs against both in CI.**
- **A FalkorDB bug caught by tests.** FalkorDB 4.4 assigned relationship properties to the wrong edges when `MERGE` ran inside `UNWIND` (modes and minutes were shuffled between edges). The integration suite has a regression test, and Compose and CI pin 4.22.1, which fixes it.
- **Computed dates.** Dates come from `rules.ts`, not the database, so reordering is a single write and the rules are unit-tested in isolation. The browser runs the same module, so optimistic edits show the right dates instantly.
- **Optimistic locking.** Every structural write sends the route's `version`; the Cypher only matches when it is unchanged and bumps it. A mismatch returns 409, and the client rolls back and refetches, so two friends editing at once never overwrite each other silently. Edits to one route are queued so each reads the version the last one returned.
- **Gaps in `Stop.order` are allowed.** Order is only used for sorting, so deleting a stop is one statement with no renumbering. FalkorDB has no multi-statement transactions, so every write is a single atomic statement.

## Running it locally

Requires Node 22+, pnpm 9 and Docker.

```bash
pnpm install
```

```bash
cp .env.example .env
```

```bash
pnpm db:up
```

```bash
pnpm db:migrate && pnpm db:seed
```

The seed prints a one-time link that makes the first person to open it the trip's owner. Then start the API (port 8080) and the web app (port 3000):

```bash
pnpm dev
```

Open http://localhost:3000, sign in with your name, and open the owner link from the seed output. Re-running the seed is safe: reference data is refreshed and existing routes are left alone (`pnpm db:seed --force-routes` re-creates them). `pnpm db:reset` wipes the local graph and seeds again.

To use Neo4j instead: `docker compose --profile neo4j up -d neo4j`, set `DB_DIALECT=neo4j` and the `NEO4J_*` variables, then migrate and seed.

## Testing

| Area | Command | What it covers |
|---|---|---|
| Rules and web | `pnpm test` | 584 tests. The rules (334): dates across month ends, China entries split by Hong Kong, an event on the arrival day, a 31-day entry flagged, reorders, policy end date, splits and settling up, reminders, ordering by travel time. Contracts (45). The web app (205): its pure modules, the offline store and outbox, and components in jsdom (the expense form, the reminders card, Suggest a better order, the sign-in gate) |
| API | `pnpm test:integration` | 750 tests in 53 files, most against a throwaway graph seeded with the sample trip: roles and invites, reorder and 409s, add/edit/remove stops, duplicate, shared library, votes and comments, compare, pathfinding, export, the graph explorer, bookings, the inbox (with a fake reader), expenses, reminders (with a fake Telegram and mailer), rate limits, live updates over Redis, backup and restore, search and recommendations. Set `DB_DIALECT=neo4j` to run them on Neo4j |
| UI | `pnpm test:e2e` | Playwright (about 110 tests): add a stop, reorder, duplicate a route, compare, plan an activity from the library, the graph explorer, booking links, the inbox, expenses and settling up, reminders, offline (a saved trip opening with no network needs the production build, as in CI), a nights change under 100 ms on 11 and 20 stops, phone-width layout |
| Like a user | `pnpm usertest` | Journeys a person takes (first visit, the demo tour, a first-time planner, a friend opening an invite on a phone) on a laptop-sized and a phone-sized browser, with a screenshot after every step and a report of what they would hit: sideways scrolling, buttons too small to tap, text cut short, errors on screen, failed requests. `USERTEST_URL=<deployment>` runs the look-around journeys against a deployed copy. Written for agents to run and extend: [apps/web/usertest/README.md](apps/web/usertest/README.md) |

CI runs all of these on every pull request, plus lint, typecheck and a Docker build of the API. The user tests run when they change, by hand from the Actions tab, and on Vercel previews once a bypass secret is set (see the user-test README).

## Data pipeline

`pipelines/` is a Python 3.12 package (uv, DuckDB, pydantic, pytest) that builds Gadaboo's place catalogue from open data, following the [Trip Data Platform Spec](docs/data-platform-spec.md). So far it extracts Overture Maps Places for each city's area straight from the public GeoParquet (bounding-box reads, no full downloads), stages it into one `staged_place` schema with normalised names and Gadaboo's 33-category taxonomy, runs quality checks and writes a run report. Foursquare Open Source Places is wired up but disabled until the owner has access, since its official copies now need an account. Every source's licence and attribution is recorded in `pipelines/sources.yaml`.

```sh
cd pipelines && uv sync
uv run python -m gadaboo_data run --cities TYO,OSA   # extract, stage, check, report
uv run pytest                                        # offline tests on checked-in fixtures
```

CI runs ruff and pytest for the pipeline; `.github/workflows/data-pipeline.yml` runs it monthly and uploads to Cloud Storage once `DATA_BUCKET` is set. Details in [pipelines/README.md](pipelines/README.md).

Beyond those 108 cities, `seed/world/` holds the rest of the world's cities, countries and airports (`scripts/world-data.py` builds it from GeoNames and OurAirports), and cities outside the catalogue get ideas from Wikidata the first time a trip goes there; see [docs/world-data.md](docs/world-data.md).

The pipeline now ends by ranking the places per city (a graph budget of about 8,000, a category mix, provenance on every place) and writing a checked **bundle**. A load job, the API image run as a Cloud Run Job, merges the newest passing bundle into the graph without touching votes, plans or hand edits; the Activities page filters and pages the result, and the public **Data** page (at /data) shows each source's licence, attribution, counts, freshness and the latest quality checks. Run it locally with `pnpm db:load-bundle --bundle pipelines/out/bundles --dry-run`; see [docs/data-platform.md](docs/data-platform.md).

## Flight prices

Each flight between two airports on a trip's current route gets a daily price snapshot (the planned date and 3 days either side), a price history chart, a plain-language "book now or wait" estimate and a notice when a price falls 15% below its previous low. When no fare is found for the planned date, the flight is tracked by the cheapest fare within 3 days of it, and the app says which day the price is for. The feature is off until `FLIGHT_PRICES_ENABLED=true`. Prices come from the Travelpayouts Data API (cached fares from recent searches, so they are estimates and the app says so); the provider choice and the options that were ruled out are in [docs/flight-prices-provider-spike.md](docs/flight-prices-provider-spike.md). Nothing is scraped.

- **Daily job:** `node dist/flight-snapshots.js` in the API image (run it as a Cloud Run Job on a schedule), or `pnpm flights:snapshot` locally. It does nothing until `FLIGHT_PRICES_ENABLED` is on and `TRAVELPAYOUTS_TOKEN` is set (a Secret Manager secret, never in the repo), takes one snapshot per route and day (re-runs cost nothing), keeps to `FLIGHT_PRICES_DAILY_BUDGET` requests a day and stops at the provider's rate limit. `--dry-run` prints the plan.
- **Watches:** anyone on a trip can watch a flight (the flight out, between stops or home) from its price panel or the cost panel, with a drop percent and an optional target. The daily job sends a price-drop notice (web push by default) when a watched price falls that far below where it was when they started watching, or under the target. A stay's area can be watched on its typical price (the Inside Airbnb median), checked when the stay data loads; there is no live hotel provider yet ([docs/hotel-prices-provider-spike.md](docs/hotel-prices-provider-spike.md)).
- **Demo mode:** `FLIGHT_PRICES_PROVIDER=demo` with `pnpm flights:snapshot --demo-seed` writes invented history, labelled "Sample data" everywhere it shows. End-to-end tests use it.
- **API:** `GET /legs/:id/flight-prices` and `GET /trips/:id/flight-prices` (any member, viewers included). The signal is the pure `bookingSignal` in `packages/rules`.

## Trip setup agent

**Plan a new trip** asks five short questions, then `POST /trips/:id/setup` plans the trip:

1. **Read the answers.** The planner gets the quiz as a brief: dates, home, cities and countries, notes, interests, pace, must-dos, group size, budget and comfort levels, with what `city_details` says about the picked cities and what `cities_in_country` says about the countries, so it needs fewer rounds (`PLANNER_MAX_ROUNDS`, default 6).
2. **Draft a route straight away.** While Gemini works, the built-in rules plan in a moment and their stops go on the route, shown on the setup page (and in `GET /trips/:id/setup` as `draft`) as a first draft. Gemini's plan then replaces the draft's stops on that route; if the group changed the draft meanwhile, it stays as they left it and the plan goes on a new route.
3. **Choose the places.** Gemini calls functions over the graph (`search_places`, `cities_in_country`, `city_details` with each city's daily cost at the chosen comfort levels and the neighbourhoods Gadaboo knows, `travel_between` with times and fares in the chosen cabin) and answers with cities in order, rough nights, neighbourhoods to stay in, ideas and tips, in a JSON schema. With Google Maps and Search grounding it can check places against Maps and the web; ideas that match a Maps place get its Maps link. Its answer is checked again with zod.
4. **Fit the route.** `fitRoute` in `packages/rules` shares the nights to the home-by date and puts each must-do on its day, keeping the planner's order. Cities that don't fit are listed, not squeezed in.
5. **Set it up.** Stops (with the best way between them), suggested neighbourhoods and ideas tagged "suggested" (a few at a time), flight estimates there, between and home, and a budget check against the estimate. If the route is empty the plan goes on it; otherwise on a new route.

The steps report progress while they run (`GET /trips/:id/setup`); progress is kept on the trip, so any API instance can answer the poll. One run at a time: a second `POST` while one is going gets a 409, and a run that stops without finishing (its instance went away) reads as failed once the planner's time limit plus a minute has passed, and can be run again. If no model is configured, or the caller has used today's AI setups, the built-in rules plan instead; if the model fails or takes longer than `PLANNER_TIMEOUT_MS` (default 90 seconds), the rules' draft stands. The rules plan the cities named, plus the best-known cities of each country named, ordered from home. The result says which planner made it. To use Gemini on Vertex AI, enable the Vertex AI API in the project, give the API's service account `roles/aiplatform.user`, and set `VERTEX_PROJECT_ID` (and `VERTEX_REGION`, default `global`); see `.env.example`. The same setting turns on the inbox reader and the Gadaboo agent. The agent's Google Flights search reads fares only when `FLIGHT_SEARCH_BROWSER` points at a Chromium (the API image includes Chromium and sets it; build with `--build-arg WITH_CHROMIUM=0` to leave it out); otherwise it shares the Google Flights link.

## Deploying

Production runs in `us-central1`:

- **Database:** FalkorDB in Docker on a free-tier e2-micro VM (Container-Optimized OS, AOF persistence on the boot disk) with a static internal IP. Port 6379 is reachable only inside the VPC.
- **API:** Cloud Run, reaching the VM through Direct VPC egress (`--network default --subnet default --vpc-egress private-ranges-only`). On startup it retries the database connection while the VM boots, then applies `db/schema` and runs the seed when `DB_AUTO_MIGRATE` and `DB_AUTO_SEED` are on. Both are idempotent: reference data is refreshed and routes are only created once. While the trip has no owner, the startup log prints a one-time "Claim ownership of the trip" link.
- **Web:** Vercel's GitHub integration deploys `apps/web` on every push to main.
- **CI identity:** GitHub Actions signs in to Google Cloud with workload identity federation, so no service-account key exists anywhere.

`deploy.yml` builds the API image to Artifact Registry, deploys it to Cloud Run and checks `/health`. It is skipped until its repository variables exist (listed at the top of the workflow). Its `web` job is only for token-based Vercel deploys and stays skipped without `VERCEL_TOKEN`. It also points the `trippr-backup`, `trippr-reminders` and flight-price jobs at the new image when they exist.

**Backups and reminders** ([docs/operations.md](docs/operations.md)): the VM is only reachable inside the VPC, so the daily backup runs as a Cloud Run Job from the API image (`node dist/backup.js --drill`): it exports the graph to Cloud Storage, restores it into a scratch graph to prove it can be restored, and keeps 14 daily, 8 weekly and 12 monthly copies. Add disk snapshots of the VM for the layer below. `pnpm db:restore` rebuilds any backup into an empty graph. The daily reminders run the same way (`node dist/reminders.js`). `backup.yml` does the export daily for a database GitHub can reach.

**Scaling:** the API runs one instance by default. For more (`API_MAX_INSTANCES`), set `LIVE_BUS=redis` so live updates and presence go through FalkorDB's own Redis; `API_MIN_INSTANCES=1` removes cold starts. Requests are rate-limited per address (600 a minute overall, 20 for sign-in shortcuts and invite links).

**Reaching it from mainland China:** Vercel, Clerk and `*.run.app` are often blocked or slow there. Save the trip for offline on each phone before leaving (trip overview → Offline): the saved itinerary, bookings and expenses open without the network, and expenses recorded there are sent once a connection gets through.

Production settings:

- **API secrets** (Secret Manager): `trippr-app-jwt-secret` (generated) and `trippr-falkordb-url` (`redis://<VM internal IP>:6379`); for email reminders, a Postmark server token (mapped into the reminders job as `POSTMARK_SERVER_TOKEN`).
- **API settings** (repository variables): `AUTH_JWKS_URL` and `AUTH_ISSUER` from Clerk (public values), `DEMO_TRIP_ID=demo-trip` (the made-up sample trip in `seed/demo-trip.json`; the demo refuses any other trip), and `WEB_ORIGIN` and `PUBLIC_WEB_URL` set to the Vercel URL. To let Vercel's preview deployments use the API too, add a pattern for them to `WEB_ORIGIN`, e.g. `https://gadaboo.ca,https://gadaboo-git-*-brady-e9fc.vercel.app` (one `*`, inside the host's first label with fixed text beside it; the API refuses to start with a broader one such as `https://*.vercel.app`). `AUTH_DEV_LOGIN` must stay off; the API refuses to start with it on in production. For the AI features (trip setup, the Gadaboo agent, the inbox), `VERTEX_PROJECT_ID` (optional `VERTEX_REGION`, `PLANNER_PROVIDER`, `PLANNER_MODEL`, `ASSISTANT_MODEL`, `INBOX_MODEL` to change models, and `PLANNER_THINKING` (default `low`) for how hard the planner thinks on each round), with the Vertex AI API enabled and `roles/aiplatform.user` for the API's service account. No AI key is stored anywhere. Without it the AI features are off and trip setup uses the built-in rules.
- **Web** (Vercel environment variables): `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`. `CLERK_SECRET_KEY` is optional; without it Clerk runs client-side only and the Next.js middleware stays off.

## Decisions on the open questions

| Question | What the code does now |
|---|---|
| Production database | Both work; FalkorDB is the default. Pick one when deploying (`DB_DIALECT`). |
| Clerk or Auth.js | Clerk. The API verifies Clerk tokens via JWKS and the web app uses Clerk when its keys are set. Live in production. |
| Separate API or route handlers | Separate Fastify API, as in the spec. |
| Accounts for friends | Everyone signs in; an invite link adds them with a role. |
| Library per trip or global | Per trip (`(Activity)-[:FOR]->(Trip)`), so strangers' trips never leak into yours. |
| Live presence | Built: server-sent events from the API; one Cloud Run instance by default, more with `LIVE_BUS=redis`. |
| Budget layer | Built: planned costs per route and per person with a target, and shared expenses with balances and settling up. |
| Domain | Not chosen. |

## 90-second demo script

1. Open "Sample trip: East Asia" and show the two routes, "Main" and "With Shanghai".
2. Compare them: shared stops, unique stops, nights per country.
3. Add an activity in Beijing and show it appearing in every route through Beijing.
4. Move Wuhan earlier: the dates shift and the China entry counter updates.
5. Ask "is there a train from Wuhan to Hong Kong?" on the Paths page.

## Security

See [SECURITY.md](SECURITY.md) for how to report a problem. CI scans every push for committed secrets.

## License

[MIT](LICENSE) © 2026 Brady Walintschek. The bundled IBM Plex fonts are under the SIL Open Font License ([apps/web/src/app/fonts/OFL.txt](apps/web/src/app/fonts/OFL.txt)).
