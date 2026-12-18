# World data: cities, countries, airports and ideas anywhere

The data pipeline covers the trip's 108 cities in depth: places from five open sources, matched, ranked and
enriched (see [data-platform.md](data-platform.md)). The rest of the world gets lighter data. That's enough to plan
a route there, find its airports, swipe on its sights and log its expenses.

## What's in `seed/world/`

| File | What | Source and licence |
|---|---|---|
| `cities.json` | About 10,700 cities: every city of 50,000 people or more, every capital, and towns of 15,000 or more with their own airport with scheduled flights (Siem Reap, Queenstown, Cusco). Each has a three-letter code, its country, coordinates, time zone and population | [GeoNames](https://www.geonames.org) (CC BY 4.0), through the `geonamescache` package |
| `countries.json` | The 218 countries those cities are in, beyond the 19 in `seed/countries.json`: name, a colour for the trip strip, the capital's time zone, currency and continent | GeoNames |
| `airports.json` | About 2,600 large and medium airports with scheduled flights, each serving one city | [OurAirports](https://ourairports.com/data/) (public domain) |

The 108 hand-picked cities in `seed/cities.json` keep their codes and details. World cities within 20 km of one of
them are left out.

### How the files are made

```sh
uv run --no-project --with geonamescache==3.0.2 python scripts/world-data.py
```

The script takes about 40 seconds. It downloads OurAirports' `airports.csv` from GitHub and writes the three
files. Then run `node seed/validate-seed.mjs`, which checks every code is unique and every airport serves a city
that exists.

- **Districts are left out.** A ward of Tokyo or a borough of New York is skipped when it lies close to a city
  three times its size. "Close" is 10, 15 or 20 km depending on how big the bigger city is. Capitals, and towns
  with their own airport (Newark), stay.
- **Codes stay three letters.**
  1. First, the IATA metropolitan code where there is one (LON, PAR, NYC, YTO).
  2. Then the code of the city's own airport (CUZ, LIM, ZRH).
  3. Last, letters of its name, preferring codes no airport uses. A few small towns end up with codes that look
     arbitrary (Siena is IDQ), because the busy first letters run out. Search finds cities by name, so nobody has
     to know the codes.
- **Airports serve one city:**
  - the city named as the airport's town;
  - otherwise the one with the biggest pull, population over distance squared. So Lima's airport, which sits in
    Callao, serves Lima.
- **Names are tidied.** GeoNames writes some Japanese and Korean cities with their suffix ("Nara-shi"); the script
  drops it.

### The welcome page's airport list

The welcome page's "Based out of" box searches before anyone has signed in, so it can't use the API. It reads
`apps/web/public/data/home-airports.json`, made from these files and `seed/hubs.json`:

```sh
node scripts/home-airports.mjs
```

Run it whenever the seed changes. A web test fails when the file is out of step.

### How they get into the graph

`seedDatabase` loads the world after the trip's own cities (`apps/api/src/db/world.ts`), in batches of 1,000.

- **Cost:** about half a second on FalkorDB.
- **Only once per version of the files:** a `Migration` marker records which version is in the graph, so a restart
  skips the load.
- **Search fields:** each City gets a `population` and a `searchName` (lower case, accents removed).
- **Airports become `Hub` nodes** with `source: 'OurAirports'`. A hand-curated hub with the same code, from
  `seed/hubs.json`, is left as it is.
- **Test graphs** skip the world unless a test asks for it (`startHarness({ world: true })`).

## City search

`GET /cities?q=` matches the accent-free name, the code or the country, and keeps the 200 biggest matches. They
are then ordered:

1. the exact name;
2. names starting with the text, or the city's own code;
3. a word in the name starting with the text;
4. the rest.

Within each group, bigger places come first. So "kyo" finds Kyoto before a Thai town whose code is KYO,
"sao paulo" finds São Paulo and "Peru" lists Lima first.

## Towns not in the list

Places too small for the list (Hallstatt, Positano, a village with a guesthouse) can still be stops. When the
add-stop search has typed three letters or more, its last row offers "Not listed? Look up … on OpenStreetMap".

- **Asking.** The lookup only runs when someone presses that row, never as they type, because Nominatim's usage
  policy rules out autocomplete. `GET /cities/towns?q=` makes one Nominatim search for settlements
  (`featureType=settlement`, with address details and population). Answers are kept for an hour, and requests go
  through the same one-per-second queue as the other place lookups.
- **What comes back.** Up to six towns with their region and country. A town Gadaboo already has (the same name
  within 10 km) shows its code.
- **Adding one.** Picking one calls `POST /cities`:
  - if Gadaboo already has a city with that name within 10 km, or any city within 2 km, it returns that city;
  - otherwise it adds a City of kind `town` with the first free code made from its name (the same order the world
    script uses), the country's time zone and who added it.

The town is then an ordinary city: the route goes there, and its ideas are looked up as below.

## Ideas for any city

`apps/api/src/services/ideas/` fills in ideas for cities that have fewer than three in the trip.

**When it runs.** A route is opened or changed, and it includes such a city. The route saves straight away and the
lookup runs in the background. Lookups run one city at a time, as the query service asks. Live updates refresh
the trip's open pages when the ideas arrive.

**What it looks up.** One query to [Wikidata's query service](https://query.wikidata.org) (CC0, no key) finds
places of the pipeline's Wikidata classes around the city centre, best-known first. "Best known" means the most
Wikipedia and other Wikimedia pages; it's a fair measure of what visitors know a city for.

- **Search radius:** 8 km for a town, 12, 20 or 30 km as the city grows.
- **Classes:** `services/ideas/classes.ts` is a copy of `pipelines/config/category_map_wikidata.csv`, and a test
  keeps the two in step.

**What it keeps.** Up to 30 places, no more than six of one category, so a city of churches still gets its parks
and museums. Each becomes a catalogue idea in that trip:

- its category and colour tag;
- its pin;
- its official site (else its English Wikipedia article);
- Wikidata's one-line description, as a summary written by people, so it has no AI label;
- its Wikidata id, so the swipe card shows its photo.

Its source is listed as Wikidata (CC0).

**Rules it keeps:**
- **Once per trip and city.** A marker records it, even when nothing was found, so a quiet town isn't asked about
  again. A failed lookup isn't marked, and is tried again later.
- **Per trip.** Activity ids are `cat-wd-<QID>-<trip hash>`, because each trip keeps its own ideas and votes. A
  sight near two of the trip's cities is added once, to the first.
- **Safe from bundle loads.** These ideas carry `liveSource: 'wikidata'`, so loading a pipeline bundle never
  removes them. If a later bundle includes the same place, it matches by its Wikidata id and refreshes it.

**Settings.** `IDEAS=off` turns the lookups off. It's on by default, and off when `NODE_ENV=test`. Requests carry
`GEOCODER_USER_AGENT`, which names the app as Wikimedia asks.

## Currencies

The expense form offers every currency a country uses (155). The common ones have a rough rate to CAD to prefill
the form, and the Bank of Canada's daily rates replace those where it publishes one. For the rest, the form asks
for the rate, as it does when a rate is missing.

## What the trip will cost

The route sidebar's estimate (`packages/rules/src/estimate.ts`) answers "roughly what will this trip cost each of
us": everything booked or entered, plus a modelled figure for whatever has no price yet. Before it, the total
counted only what had been entered, so a 40-night trip with no hotels chosen read as a few hundred dollars.

**The model.** A daily amount per person at United States prices for four kinds of spending, at three set points:

| CAD per person per day, at US prices | Level 1 | Level 3 | Level 5 |
|---|---|---|---|
| Stay (one person's share of a room for two) | 60 | 140 | 430 |
| Food and drink | 45 | 90 | 220 |
| Activities | 20 | 50 | 130 |
| Around town and extras (metro, taxis, a SIM card, laundry) | 25 | 40 | 80 |

Each is multiplied by the country's **price level**: the World Bank's PPP conversion factor divided by the market
exchange rate, with the United States at 1.0 (Japan 0.65, China 0.47, Vietnam 0.29 in the 2025 figures).
`scripts/price-levels.mjs` writes `packages/rules/src/price-levels.ts` from the World Bank API (indicators
`PA.NUS.PPP` and `PA.NUS.FCRF`, CC BY 4.0; 197 countries). Taiwan has no World Bank figure and uses a stated
assumption; the panel lists any such country.

**Stays, by city.** One price level covers a whole country, and hotels don't follow it everywhere: a room in Bali
costs more than Indonesia's average, a room in Kyoto more than one in Hiroshima. So a stop's modelled stay is
multiplied by its city's factor where one is known (`packages/rules/src/city-stay-levels.ts`): twelve cities, from
0.75 (Yogyakarta) to 1.5 (Bali, Lombok, Koh Samui), with Tokyo at 1.2 and Kyoto at 1.35. Food, activities and
getting around are not adjusted. A factor compares the city's median 3-star hotel price with its country's, both
from Budget Your Trip's hotel pages (read from search excerpts on 2026-12-05); the file says what each one rests
on and why the rest have none. It is one source whose prices run low and whose resort-island figures are thin, so
factors are rounded, capped at 1.5 and left out under 15%; every city in mainland China, Hong Kong, Singapore,
South Korea and Taiwan is unadjusted for want of two comparable figures. The panel names the cities it adjusted.

The three sliders (where you sleep, what you eat, what you do) each go from 1 to 5; levels 2 and 4 sit at equal
ratios between the set points. "Around town" follows the stay and food sliders. The owner's sliders are saved on the
trip (`styleStay`, `styleFood`, `styleActivities`), so everyone sees the same estimate; anyone else can move them
to try a style without saving.

**Tickets.** A flight is `40 + 0.10/km` for the first 1,500 km and `0.085/km` after that, one way, economy, the
same everywhere. High-speed rail, trains, buses and boats are a per-km rate at US prices times the arrival
country's price level. Distances are straight lines between cities. Home is read off the tickets: where the first
ticket into the first stop leaves from, or where the last ticket home lands. A trip with neither yet has its
flights from and to home left out, and the panel says so.

**What replaces the model.** A chosen or booked hotel's price, a stay or travel figure entered on a stop, priced
tickets (the daily flight snapshot's prices included), and planned activities' costs, which count as the least a
stop's activities cost. The panel shows how much of each line is booked or entered.

**How it was set, and how far to trust it.** The set points were chosen so that a day's total lands inside the
daily budgets 2026 travel guides give for Japan, China, Vietnam and Bali at budget, mid-range and luxury level;
`packages/rules/test/estimate.test.ts` holds those ranges. It is a model of typical spending, not a quote: the
panel shows a range (the modelled part from 20% under to 30% over), a whole-economy price level is not a tourist
price index, one level covers a whole country apart from the twelve cities whose stays are adjusted, and flight prices ignore
season and how far ahead you book. Nobody's actual spending has been compared against it yet; the Expenses page
will have the real figures once the trip happens.

## Not covered (yet)

- **Entry rules** exist for the 19 Asian countries in `seed/countries.json`, and only for **Canadian passports**:
  what is needed (visa-free, an online authorisation, an e-visa, a visa on arrival), the days a stay may last, any
  arrival form, and a sentence of what to do. Each rule names the Government of Canada page it was read from
  (`sourceUrl`) and the day (`checkedOn`, 2026-12-05); the checks panel shows both and says to confirm before
  booking. They were read from search excerpts of those pages, not the full pages, and fees came from secondary
  sources, so fees are not stored. Known loose ends on that day: China's visa-free policy officially ended
  2026-12-31, with an extension to 2028-12-31 reported in the news only (the route warns until the rule is
  updated); Brunei (90 days officially, 14 by other sources); Mongolia (possibly a temporary scheme); Nepal
  (whether applying online first is required). Elsewhere, and for other passports, there's no entry check.
- **Stay prices and Areas** (the neighbourhood cards) come from the pipeline, so only the 108 cities have them.
- **Travel between world cities** uses the built-in estimates for flights, trains, buses and driving; there are no
  stored timetables.
- **Looked-up towns** take their country's time zone. That's wrong for the rare town in a country that spans
  several time zones (the western US, Russia, Brazil, Australia), which shifts its day boundaries by an hour or
  more.
