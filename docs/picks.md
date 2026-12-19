# Picks: a curated starting list for every city

`seed/picks/<CITY>.json` holds a hand-curated list of things to do for each of the 208 cities in
`seed/cities.json`, and the neighbourhoods worth staying in. When a route first visits a city, the
city's picks are added to the trip's library as ideas (never planned), next to the Wikidata sights
and, for the catalogue trip, the pipeline's catalogue. They fill the gap the live Wikidata lookup
leaves: food, markets, neighbourhoods to wander, views, day trips and the things people actually go
for, each with a one-line reason, a visit length, the best time of day and a price level.

The text was written by an AI model (Claude) from what it knows, so the app labels every summary as
AI-written, the same way it labels the pipeline's enrichment. Every pick is then checked against
Overture Maps places (`pnpm picks:verify`, below): a pick whose name is found near where it should
be takes Overture's pin; one that is not found keeps the author's approximate pin only when it is
inside the city, and is flagged.

## File format

```json
{
  "city": "LIS",
  "writtenOn": "2026-12-19",
  "picks": [
    {
      "id": "pick-lis-belem-tower",
      "title": "Belém Tower",
      "nameLocal": "Torre de Belém",
      "category": "historic_site",
      "summary": "A 16th-century fortress on the Tagus, carved with ropes and armillary spheres; the queue is shortest at opening.",
      "durationMin": 60,
      "bestTime": "morning",
      "indoor": false,
      "priceLevel": "$",
      "goodFor": ["views"],
      "costCad": 15,
      "mapsQuery": "Torre de Belém, Lisbon",
      "lat": 38.692,
      "lon": -9.216
    }
  ],
  "areas": [
    { "id": "area-lis-baixa", "name": "Baixa and Chiado", "vibes": ["central", "transit", "food"], "lat": 38.711, "lon": -9.139 }
  ]
}
```

| Field | Rule |
|---|---|
| `id` | `pick-<city code in lower case>-<slug>`, unique across all files, never reused for another place |
| `title` | The name a visitor would search for, in English where one is in common use (`Forbidden City`), otherwise the local name in Latin script (`Mercado da Ribeira`). No city name, no "Visit ..." |
| `nameLocal` | Optional. The name in the local script or language when it differs from `title` (`浅草寺`, `Torre de Belém`). Helps the Overture check |
| `category` | One of the categories in `pipelines/config/taxonomy.csv`; the colour tag (culture, nature, food, sport, tech, other) comes from it |
| `summary` | One sentence, 50 to 160 characters: what it is and why go, concrete. No opening hours or prices (they change), no "must-see", "hidden gem" or "iconic" |
| `durationMin` | A typical visit in minutes, 15 to 720 (a day trip is 480 to 720) |
| `bestTime` | `morning`, `afternoon`, `evening`, `night` or `any` |
| `indoor` | true when most of the visit is under a roof |
| `priceLevel` | `free`, `$`, `$$` or `$$$` per person |
| `goodFor` | Any of `rain`, `families`, `nightlife`, `views` |
| `costCad` | Optional. A rough entry price per adult in Canadian dollars (0 when free); left out when it varies too much |
| `mapsQuery` | What to type into a map search to find it: the name and the city |
| `lat`, `lon` | The author's approximate position (three decimals). Replaced by Overture's when the check finds the place |
| `verified` | Written by `picks:verify`: `{ "source": "overture", "id": "...", "name": "...", "distanceM": 85, "score": 0.93, "release": "2026-12-16.0", "authorLat": ..., "authorLon": ... }` (Overture's name for it, how far it was from the author's pin, how alike the names are, and the author's pin, which later checks search around), or `null` when the place was not found |

`areas` adds neighbourhoods to stay in for cities that have fewer than three in `seed/areas.json`;
`picks:merge-areas` copies them there (the explorer migration and the trip-setup planners read that
file). Vibes are `central`, `transit`, `food`, `nightlife`, `culture`, `quiet`, `beach`, `budget`.

## What makes a good list

- **15 to 25 picks a city**: about 24 for a big city, 15 for a small town or an island base.
- **A mix**: roughly a third culture, a quarter nature (parks, views, beaches, walks, day trips), a
  quarter food (markets, food halls, food streets, a dish's best-known old institutions), and the
  rest nightlife, shopping streets, spas, sport and tech where the city is known for them.
- **Things that last**: places that have been open for years and are still open; no new or
  trend-driven restaurants, no events with a single date.
- **Concrete**: a specific place or street someone can put on a map. A walk names its start.
- **Only what the author is sure of.** Fewer, correct picks beat more, doubtful ones.

## How the check matches

For each pick, the Overture places within 2.5 km of the author's pin (5 km for a day trip) are compared by
name with its title, local name and the first part of its Maps query (the pipeline's own `name_similarity`,
which compares Chinese, Japanese, Korean and Thai names as character pairs). A name similarity of 0.92 or
more is a match anywhere in that circle; 0.8 or more within 800 m. The closest, best-named place wins and its
pin replaces the author's. A pick that is not found is not necessarily wrong (a street, a district or a
viewpoint often has no place record), but it is the first thing to look at.

## Commands

```sh
node seed/validate-seed.mjs                         # every file's format and references (CI runs it)
pnpm picks:verify -- --cities LIS,OPO               # check picks against Overture Maps (needs network)
pnpm picks:verify -- --only-unverified --suggest --report out/missed.json
                                                    # look again for the picks not found, listing the closest
                                                    # Overture names within 12 km for a person to judge
pnpm picks:merge-areas                              # copy new areas into seed/areas.json
```
