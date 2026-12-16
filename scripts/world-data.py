"""
Builds Gadaboo's world reference data: seed/world/{countries,cities,airports}.json.

Sources (both free to reuse):
  - GeoNames, through the geonamescache package (cities over 15,000 people and
    every country): CC BY 4.0, https://www.geonames.org
  - OurAirports airports.csv: public domain, https://ourairports.com/data/

Run from the repository root:
  uv run --no-project --with geonamescache==3.0.2 python scripts/world-data.py

Which cities: every city of 50,000 people or more, every capital, and smaller
towns (15,000+) that have their own airport with scheduled flights, which
catches most places people fly to (Siem Reap, Queenstown, Cusco). Districts of
a bigger city (a ward of Tokyo, a borough of London) are left out. The 108
hand-picked cities in seed/cities.json keep their codes and details; world
cities near one of them are skipped.

Codes stay three letters: the IATA metropolitan code where there is one (LON,
PAR, NYC), else the code of the city's own airport, else letters of its name.
"""

from __future__ import annotations

import csv
import io
import json
import math
import unicodedata
import urllib.request
from datetime import date
from itertools import product
from pathlib import Path

import geonamescache

ROOT = Path(__file__).resolve().parent.parent
SEED = ROOT / "seed"
OUT = SEED / "world"
AIRPORTS_URL = "https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv"
MIN_POPULATION = 50_000
MIN_POPULATION_WITH_AIRPORT = 15_000

# IATA metropolitan area codes: one code for a city with several airports.
METRO = {
    ("GB", "London"): "LON", ("FR", "Paris"): "PAR", ("US", "New York City"): "NYC", ("US", "Chicago"): "CHI",
    ("US", "Washington"): "WAS", ("US", "Houston"): "HOU", ("US", "Detroit"): "DTT", ("IT", "Rome"): "ROM",
    ("IT", "Milan"): "MIL", ("SE", "Stockholm"): "STO", ("RU", "Moscow"): "MOW", ("AR", "Buenos Aires"): "BUE",
    ("BR", "São Paulo"): "SAO", ("BR", "Rio de Janeiro"): "RIO", ("BR", "Belo Horizonte"): "BHZ", ("CA", "Toronto"): "YTO",
    ("CA", "Montréal"): "YMQ", ("CA", "Vancouver"): "YVR", ("DE", "Berlin"): "BER", ("RO", "Bucharest"): "BUH",
    ("TR", "Istanbul"): "IST", ("IR", "Tehran"): "THR", ("AE", "Dubai"): "DXB", ("GB", "Manchester"): "MAN",
    ("BE", "Brussels"): "BRU", ("NO", "Oslo"): "OSL", ("PL", "Warsaw"): "WAW", ("CO", "Bogotá"): "BOG",
    ("US", "Los Angeles"): "LAX", ("US", "San Francisco"): "SFO", ("ZA", "Johannesburg"): "JNB", ("MX", "Mexico City"): "MEX",
    ("AU", "Sydney"): "SYD", ("AU", "Melbourne"): "MEL", ("NZ", "Auckland"): "AKL", ("EG", "Cairo"): "CAI",
    ("IN", "Mumbai"): "BOM", ("IN", "New Delhi"): "DEL", ("IN", "Delhi"): "DEL", ("IN", "Bengaluru"): "BLR",
}

# Distinct colours for countries without a hand-picked one (they colour the trip strip).
PALETTE = [
    "#d94f4f", "#e0a030", "#8e5cc7", "#5c7cc7", "#3fa7a0", "#4f86d9", "#3f9b5a", "#c75c8e", "#b5753a", "#2f8f8f",
    "#7a6fd1", "#cc6d3d", "#5a9e3a", "#b84a7a", "#3a7fb5", "#9a8a2e", "#c24f63", "#4a9b80", "#8d5fb0", "#d0833a",
]


def ascii_name(s: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFKD", s) if ch.isascii() and ch.isalpha()).upper()


def town_key(name: str) -> str:
    """Letters only, without a trailing "City": "New York" and "New York City" are the same town."""
    key = ascii_name(name)
    return key[: -len("CITY")] if key.endswith("CITY") and len(key) > 4 else key


def clean_name(name: str, country: str) -> str:
    """GeoNames writes some Japanese and Korean cities with their suffix ("Nara-shi", "Gimhae-si")."""
    if country == "JP" and name.endswith("-shi"):
        return name[: -len("-shi")]
    if country == "KR" and name.endswith("-si"):
        return name[: -len("-si")]
    return name


def km(a: tuple[float, float], b: tuple[float, float]) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (*a, *b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def load_airports() -> list[dict]:
    with urllib.request.urlopen(AIRPORTS_URL, timeout=60) as res:
        rows = list(csv.DictReader(io.StringIO(res.read().decode("utf-8"))))
    keep = []
    for r in rows:
        if r["type"] not in ("large_airport", "medium_airport") or r["scheduled_service"] != "yes" or len(r["iata_code"]) != 3:
            continue
        keep.append(
            {
                "iata": r["iata_code"],
                "name": r["name"],
                "lat": round(float(r["latitude_deg"]), 3),
                "lon": round(float(r["longitude_deg"]), 3),
                "country": r["iso_country"],
                "municipality": r["municipality"],
                "large": r["type"] == "large_airport",
            }
        )
    return keep


def code_candidates(name: str):
    letters = ascii_name(name) or "XXX"
    first = letters[0]
    if len(letters) >= 3:
        yield letters[:3]
    rest = [c for c in letters[1:] if c not in "AEIOU"] or list(letters[1:]) or ["X"]
    for i in range(len(rest)):
        for j in range(i + 1, len(rest)):
            yield first + rest[i] + rest[j]
    for a, b in product(letters[1:] or "X", repeat=2):
        yield first + a + b
    for a, b in product("ABCDEFGHIJKLMNOPQRSTUVWXYZ", repeat=2):
        yield first + a + b
    # A busy first letter (S, K, B) can run out of codes: then any free code, starting with the name's other letters.
    for lead in [*letters[1:], *"ABCDEFGHIJKLMNOPQRSTUVWXYZ"]:
        for a, b in product("ABCDEFGHIJKLMNOPQRSTUVWXYZ", repeat=2):
            yield lead + a + b


def main() -> None:
    gc = geonamescache.GeonamesCache()
    countries = gc.get_countries()
    raw = [{**c, "name": clean_name(c["name"], c["countrycode"])} for c in gc.get_cities().values()]
    airports = load_airports()

    seed_cities = json.loads((SEED / "cities.json").read_text())
    seed_countries = {c["iso"]: c for c in json.loads((SEED / "countries.json").read_text())}
    # Codes the app has retired (old city versions of Shanghai's hubs) stay unused.
    used = {c["code"] for c in seed_cities} | {"PVG", "LYD"}

    capitals = {(iso, c["capital"]) for iso, c in countries.items() if c.get("capital")}
    by_airport_town = {(a["country"], town_key(a["municipality"])) for a in airports if a["municipality"]}

    def wanted(c: dict) -> bool:
        if c["population"] >= MIN_POPULATION or (c["countrycode"], c["name"]) in capitals:
            return True
        return c["population"] >= MIN_POPULATION_WITH_AIRPORT and (c["countrycode"], town_key(c["name"])) in by_airport_town

    picked = sorted((c for c in raw if wanted(c)), key=lambda c: -c["population"])

    # Leave out districts (a ward of Tokyo, a borough of New York): a city close to one three times its size in
    # the same country, closer the smaller the big one is. A town with its own airport (Newark) stays.
    def district_radius(big: int) -> float:
        return 10 if big < 1_000_000 else 15 if big < 5_000_000 else 20

    kept: list[dict] = []
    grid: dict[tuple[int, int], list[dict]] = {}
    for c in picked:
        p = (c["latitude"], c["longitude"])
        cell = (int(p[0] // 1), int(p[1] // 1))
        near = [o for dy in (-1, 0, 1) for dx in (-1, 0, 1) for o in grid.get((cell[0] + dy, cell[1] + dx), [])]
        exempt = (c["countrycode"], c["name"]) in capitals or (c["countrycode"], town_key(c["name"])) in by_airport_town
        if not exempt and any(
            o["countrycode"] == c["countrycode"]
            and o["population"] >= 3 * c["population"]
            and km(p, (o["latitude"], o["longitude"])) < district_radius(o["population"])
            for o in near
        ):
            continue
        kept.append(c)
        grid.setdefault(cell, []).append(c)

    # Skip what the hand-picked seed already has (same country, within 20 km).
    def in_seed(c: dict) -> bool:
        return any(s["country"] == c["countrycode"] and km((c["latitude"], c["longitude"]), (s["lat"], s["lon"])) < 20 for s in seed_cities)

    kept = [c for c in kept if not in_seed(c)]

    # The hand-picked cities' populations, so city search can rank them alongside the rest.
    seed_population = {}
    for s in seed_cities:
        near = [c for c in raw if c["countrycode"] == s["country"] and abs(c["latitude"] - s["lat"]) < 0.3 and km((c["latitude"], c["longitude"]), (s["lat"], s["lon"])) < 15]
        if near:
            seed_population[s["code"]] = max(c["population"] for c in near)

    def own_airport(c: dict) -> dict | None:
        town = town_key(c["name"])
        mine = [a for a in airports if a["country"] == c["countrycode"] and town_key(a["municipality"]) == town]
        mine = [a for a in mine if km((c["latitude"], c["longitude"]), (a["lat"], a["lon"])) < 60]
        return max(mine, key=lambda a: (a["large"], -km((c["latitude"], c["longitude"]), (a["lat"], a["lon"]))), default=None)

    # Codes: first every metro and airport code, biggest city first, so a name-made code never takes
    # an airport's (Santa Cruz must not take San Diego's SAN); then codes made from names for the rest.
    codes: dict[int, str] = {}
    for c in kept:
        options = []
        if (c["countrycode"], c["name"]) in METRO:
            options.append(METRO[(c["countrycode"], c["name"])])
        a = own_airport(c)
        if a:
            options.append(a["iata"])
        free = next((x for x in options if x not in used), None)
        if free:
            codes[c["geonameid"]] = free
            used.add(free)
    airport_codes = {a["iata"] for a in airports}
    for c in kept:
        if c["geonameid"] in codes:
            continue
        # Prefer a code no airport uses, so a city's code doesn't look like a different place's airport.
        candidates = list(dict.fromkeys(code_candidates(c["name"])))
        code = next((x for x in candidates if x not in used and x not in airport_codes), None) or next(x for x in candidates if x not in used)
        codes[c["geonameid"]] = code
        used.add(code)

    cities = [
        {
            "code": codes[c["geonameid"]],
            "name": c["name"],
            "country": c["countrycode"],
            "lat": round(c["latitude"], 4),
            "lon": round(c["longitude"], 4),
            "tz": c["timezone"],
            "population": c["population"],
        }
        for c in kept
    ]

    # Countries: every one GeoNames lists, with the capital's (else the biggest city's) time zone.
    tz_of: dict[str, str] = {}
    for c in sorted(raw, key=lambda c: -c["population"]):
        tz_of.setdefault(c["countrycode"], c["timezone"])
    for c in raw:
        if (c["countrycode"], c["name"]) in capitals:
            tz_of[c["countrycode"]] = c["timezone"]
    has_city = {c["country"] for c in cities} | {c["country"] for c in seed_cities}
    world_countries = []
    for i, (iso, k) in enumerate(sorted(countries.items())):
        if iso in seed_countries or iso not in has_city:
            continue
        world_countries.append(
            {
                "iso": iso,
                "name": k["name"],
                "color": PALETTE[i % len(PALETTE)],
                "tz": tz_of.get(iso),
                "currency": k.get("currencycode") or None,
                "continent": k.get("continentcode") or None,
            }
        )

    # Airports: those within reach of a Gadaboo city, each tagged with the city it serves: the one named as its
    # town, else the biggest pull (population over distance squared), so Lima's airport in Callao serves Lima.
    pops = {**seed_population, **{c["code"]: c["population"] for c in cities}}
    all_cities = [
        {"code": c["code"], "name": c["name"], "country": c["country"], "lat": c["lat"], "lon": c["lon"], "population": pops.get(c["code"], 0)}
        for c in [*seed_cities, *cities]
    ]
    city_grid: dict[tuple[int, int], list[dict]] = {}
    for c in all_cities:
        city_grid.setdefault((int(c["lat"] // 1), int(c["lon"] // 1)), []).append(c)
    world_airports = []
    for a in airports:
        cell = (int(a["lat"] // 1), int(a["lon"] // 1))
        near = [c for dy in (-1, 0, 1) for dx in (-1, 0, 1) for c in city_grid.get((cell[0] + dy, cell[1] + dx), [])]
        near = [(km((a["lat"], a["lon"]), (c["lat"], c["lon"])), c) for c in near if c["country"] == a["country"]]
        near = [x for x in near if x[0] < 60]
        if not near:
            continue
        town = town_key(a["municipality"])
        named = [x for x in near if town_key(x[1]["name"]) == town]
        city = (named or [max(near, key=lambda x: (x[1]["population"] or 1) / (x[0] + 5) ** 2)])[0][1]
        world_airports.append({"code": a["iata"], "name": a["name"], "lat": a["lat"], "lon": a["lon"], "cityCode": city["code"], "large": a["large"]})

    OUT.mkdir(exist_ok=True)
    stamp = date.today().isoformat()
    meta = {
        "asOf": stamp,
        "sources": [
            {"name": "GeoNames", "licence": "CC BY 4.0", "url": "https://www.geonames.org"},
            {"name": "OurAirports", "licence": "Public domain", "url": "https://ourairports.com/data/"},
        ],
    }

    def write(name: str, key: str, rows: list[dict], extra: dict | None = None) -> None:
        body = ",\n".join("    " + json.dumps(r, ensure_ascii=False) for r in rows)
        head = json.dumps({**meta, **(extra or {})}, ensure_ascii=False)[1:-1]
        (OUT / name).write_text(f"{{\n  {head},\n  \"{key}\": [\n{body}\n  ]\n}}\n", encoding="utf-8")

    write("countries.json", "countries", world_countries)
    write("cities.json", "cities", sorted(cities, key=lambda c: (c["country"], -c["population"])), {"seedPopulation": seed_population})
    write("airports.json", "airports", sorted(world_airports, key=lambda a: a["code"]))
    print(f"{len(world_countries)} countries, {len(cities)} cities, {len(world_airports)} airports")


if __name__ == "__main__":
    main()
