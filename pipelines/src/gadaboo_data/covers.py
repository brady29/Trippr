"""The covers step: a cover photo for each catalogue place and city (docs/mindtrip-features-spec.md, P5).

    python -m gadaboo_data covers [--date D] [--cities all|TYO,OSA|trip] [--refresh]

- Places: the curated places of the date that carry a `wikidata_qid` get the file their Wikidata item names as
  its image (P18). Places with no P18 get none.
- Cities: each city's Wikidata item is found by its English label near the city's centre (most sitelinks
  first); its image (P18) is the cover or, failing that, its Wikivoyage page banner (P948).
- Every file's author and licence come from the Commons API (imageinfo extmetadata). A file without a licence,
  or that isn't a photo (JPEG, PNG, WebP or GIF), is never a cover.

Writes `covers/<date>/covers.json`:

    {"fetched_at": "...", "places": {"Q385793": {cover} | null, ...}, "cities": [{BundleCityCover}, ...],
     "checked_cities": ["OSA", "TYO"]}

Answers from the newest earlier covers.json are reused (a QID or city looked up before is not asked again),
unless `refresh` is set. The bundle stage attaches the covers (bundle.py). Mirrored by zod schemas in
packages/contracts/src/catalogue.ts. One request at a time, through the polite client, with the same
User-Agent as the Wikidata extractor.
"""

from __future__ import annotations

import hashlib
import html
import logging
import re
import urllib.parse
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field

from .cities import City
from .layout import covers_file, curated_file, dated_dirs, read_json, write_json

log = logging.getLogger(__name__)

SPARQL_ENDPOINT = "https://query.wikidata.org/sparql"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
THUMB_ROOT = "https://upload.wikimedia.org/wikipedia/commons/thumb"
COVER_WIDTHS = (320, 640, 1280)
QID_BATCH = 150
COMMONS_BATCH = 50
MAX_CITY_RADIUS_KM = 30.0
MIN_INTERVAL_S = 2.0
QID_RE = re.compile(r"^Q[1-9]\d*$")
# Photos only: an SVG is a logo or a map, and a TIFF has no plain thumbnail URL.
IMAGE_MIME = re.compile(r"^image/(jpeg|png|webp|gif)$")
FILE_PATH_MARK = "Special:FilePath/"

PLACES_QUERY = """SELECT ?item ?image WHERE {{
  VALUES ?item {{ {items} }}
  ?item wdt:P18 ?image .
}}"""

CITY_QUERY = """SELECT ?item ?links ?image ?banner WHERE {{
  SERVICE wikibase:around {{
    ?item wdt:P625 ?loc .
    bd:serviceParam wikibase:center "Point({lon} {lat})"^^geo:wktLiteral .
    bd:serviceParam wikibase:radius "{radius_km}" .
  }}
  ?item rdfs:label {label}@en ;
        wikibase:sitelinks ?links .
  OPTIONAL {{ ?item wdt:P18 ?image }}
  OPTIONAL {{ ?item wdt:P948 ?banner }}
}}
ORDER BY DESC(?links)
LIMIT 5"""


# --- shapes -------------------------------------------------------------------------------------------


class BundleCover(BaseModel):
    """A Commons file with the credit it needs (bundleCoverSchema)."""

    model_config = ConfigDict(extra="forbid")

    file: str = Field(min_length=1, max_length=255)
    width: int | None = Field(default=None, ge=1)
    height: int | None = Field(default=None, ge=1)
    author: str | None
    licence: str = Field(min_length=1)
    licence_url: str | None


class BundleCityCover(BaseModel):
    """One entry of city_covers.json (bundleCityCoverSchema)."""

    model_config = ConfigDict(extra="forbid")

    city_code: str = Field(pattern=r"^[A-Z]{3}$")
    qid: str = Field(pattern=r"^Q[1-9]\d*$")
    property: Literal["P18", "P948"]
    cover: BundleCover


class BundleCoversSummary(BaseModel):
    """The manifest's `covers` section (bundleCoversSummarySchema)."""

    model_config = ConfigDict(extra="forbid")

    places: int = Field(ge=0)
    cities: int = Field(ge=0)
    source_date: str


class CoversFile(BaseModel):
    """covers/<date>/covers.json."""

    model_config = ConfigDict(extra="forbid")

    fetched_at: str
    # Every QID looked up: its cover, or None when it has none.
    places: dict[str, BundleCover | None]
    cities: list[BundleCityCover]
    # Every city looked up, with or without a cover, so a rerun doesn't ask again.
    checked_cities: list[str] = Field(default_factory=list)


# --- URLs and parsing ---------------------------------------------------------------------------------


def file_key(name: str) -> str:
    """A Commons file name as it is stored: no "File:" prefix, underscores as spaces, first letter upper."""
    name = name.strip()
    if name[:5].lower() == "file:":
        name = name[5:]
    name = name.replace("_", " ").strip()
    return name[:1].upper() + name[1:]


def commons_thumb_url(file: str, width: int) -> str:
    """The Commons thumbnail of `file` at `width` px:
    https://upload.wikimedia.org/wikipedia/commons/thumb/<a>/<ab>/<file>/<width>px-<file>. SVGs are served as PNG."""
    name = file_key(file).replace(" ", "_")
    digest = hashlib.md5(name.encode("utf-8")).hexdigest()
    quoted = urllib.parse.quote(name, safe="!$'()*,;:@~-._")
    suffix = ".png" if name.lower().endswith(".svg") else ""
    return f"{THUMB_ROOT}/{digest[0]}/{digest[:2]}/{quoted}/{width}px-{quoted}{suffix}"


def file_from_wikidata(value: str | None) -> str | None:
    """A file name from a SPARQL image value (http://commons.wikimedia.org/wiki/Special:FilePath/A%20B.jpg)."""
    if not value:
        return None
    if FILE_PATH_MARK in value:
        value = value.split(FILE_PATH_MARK, 1)[1]
    name = file_key(urllib.parse.unquote(value))
    return name or None


def qid_of(uri: str) -> str:
    return uri.rsplit("/", 1)[-1]


def plain_text(value: str | None, max_len: int = 80) -> str | None:
    """Commons' Artist field is HTML (often a link); the credit wants plain words."""
    if not value:
        return None
    text = re.sub(r"<[^>]*>", " ", value)
    text = re.sub(r"\s+", " ", html.unescape(text)).strip()
    if not text:
        return None
    return text if len(text) <= max_len else text[: max_len - 1] + "…"


def parse_place_images(bindings: Iterable[dict[str, dict[str, str]]]) -> dict[str, str]:
    """{qid: file} from the places query; the first image of an item wins."""
    out: dict[str, str] = {}
    for b in bindings:
        qid = qid_of(b["item"]["value"])
        file = file_from_wikidata(b.get("image", {}).get("value"))
        if file and qid not in out:
            out[qid] = file
    return out


@dataclass(frozen=True)
class CityImage:
    qid: str
    property: Literal["P18", "P948"]
    file: str


def parse_city_images(bindings: Iterable[dict[str, dict[str, str]]]) -> list[CityImage]:
    """Candidates from the city query, best known item first: its image, else its Wikivoyage banner."""
    out: list[CityImage] = []
    for b in bindings:
        qid = qid_of(b["item"]["value"])
        image = file_from_wikidata(b.get("image", {}).get("value"))
        banner = file_from_wikidata(b.get("banner", {}).get("value"))
        if image:
            out.append(CityImage(qid, "P18", image))
        if banner:
            out.append(CityImage(qid, "P948", banner))
    return out


def parse_commons(body: dict[str, Any]) -> dict[str, BundleCover]:
    """{file: cover} from a Commons imageinfo answer. Missing pages, files that aren't still images and files
    without a licence are left out. Keys are the names as asked for (after Commons' normalisation is undone)."""
    query = body.get("query") or {}
    asked = {n["to"]: n["from"] for n in query.get("normalized") or []}
    pages = query.get("pages") or []
    if isinstance(pages, dict):  # formatversion=1
        pages = list(pages.values())
    out: dict[str, BundleCover] = {}
    for page in pages:
        title = page.get("title")
        info = (page.get("imageinfo") or [None])[0]
        if page.get("missing") or not title or not info:
            continue
        if not IMAGE_MIME.match(info.get("mime") or ""):
            continue
        meta = info.get("extmetadata") or {}
        licence = plain_text((meta.get("LicenseShortName") or {}).get("value"), 40)
        if not licence:
            continue
        url = ((meta.get("LicenseUrl") or {}).get("value") or "").strip()
        cover = BundleCover(
            file=file_key(title),
            width=info.get("width") or None,
            height=info.get("height") or None,
            author=plain_text((meta.get("Artist") or {}).get("value")),
            licence=licence,
            licence_url=url if re.match(r"^https?://", url) else None,
        )
        out[cover.file] = cover
        if title in asked:
            out[file_key(asked[title])] = cover
    return out


def places_query(qids: list[str]) -> str:
    return PLACES_QUERY.format(items=" ".join(f"wd:{q}" for q in qids))


def city_query(city: City) -> str:
    label = '"' + city.name.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return CITY_QUERY.format(
        lon=city.lon, lat=city.lat, radius_km=min(city.radius_km, MAX_CITY_RADIUS_KM), label=label
    )


# --- fetching -----------------------------------------------------------------------------------------


class CoverFetcher(Protocol):
    def sparql(self, query: str) -> list[dict[str, dict[str, str]]]: ...

    def commons(self, titles: list[str]) -> dict[str, Any]: ...


class WikimediaFetcher:
    """The live Wikidata Query Service and Commons API, one request at a time."""

    def __init__(self, client: Any | None = None) -> None:
        if client is None:
            from .extract.http import PoliteClient

            client = PoliteClient(min_interval=MIN_INTERVAL_S)
        self.client = client

    def sparql(self, query: str) -> list[dict[str, dict[str, str]]]:
        import json

        raw = self.client.request(
            SPARQL_ENDPOINT, data={"query": query}, headers={"Accept": "application/sparql-results+json"}
        )
        return json.loads(raw)["results"]["bindings"]

    def commons(self, titles: list[str]) -> dict[str, Any]:
        import json

        params = {
            "action": "query",
            "format": "json",
            "formatversion": "2",
            "titles": "|".join(f"File:{t}" for t in titles),
            "prop": "imageinfo",
            "iiprop": "size|mime|extmetadata",
            "iiextmetadatafilter": "Artist|LicenseShortName|LicenseUrl",
        }
        raw = self.client.request(f"{COMMONS_API}?{urllib.parse.urlencode(params)}")
        return json.loads(raw)


def _chunks(items: list[str], size: int) -> list[list[str]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def commons_covers(fetcher: CoverFetcher, files: Iterable[str]) -> dict[str, BundleCover]:
    names = sorted({file_key(f) for f in files})
    out: dict[str, BundleCover] = {}
    for batch in _chunks(names, COMMONS_BATCH):
        out.update(parse_commons(fetcher.commons(batch)))
    return out


# --- the step -----------------------------------------------------------------------------------------


def _utc_now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def find_covers(out: Path, date: str) -> tuple[Path, str] | None:
    """covers.json for the date, else the newest one before it."""
    for d in [date, *reversed([d for d in dated_dirs(out / "covers") if d < date])]:
        path = covers_file(out, d)
        if path.is_file():
            return path, d
    return None


def read_covers(path: Path) -> CoversFile:
    return CoversFile.model_validate(read_json(path))


def curated_qids(out: Path, date: str) -> list[str]:
    """The Wikidata QIDs of the date's curated places."""
    from .duck import connect, sql_str

    path = curated_file(out, date)
    if not path.is_file():
        raise FileNotFoundError(f"No curated places for {date} ({path}); run curate first")
    con = connect()
    try:
        found = con.execute(
            f"SELECT DISTINCT wikidata_qid FROM read_parquet({sql_str(path.as_posix())}) "
            "WHERE wikidata_qid IS NOT NULL"
        ).fetchall()
    finally:
        con.close()
    return sorted({q for (q,) in found if q and QID_RE.match(q)}, key=lambda q: int(q[1:]))


def build_covers(
    out: Path,
    date: str,
    *,
    cities: list[City],
    fetcher: CoverFetcher | None = None,
    qids: list[str] | None = None,
    refresh: bool = False,
    fetched_at: str | None = None,
) -> tuple[Path, CoversFile]:
    """Look up the covers of the date's curated places and of `cities`, and write covers/<date>/covers.json."""
    qids = curated_qids(out, date) if qids is None else qids
    previous = None if refresh else find_covers(out, date)
    cache = read_covers(previous[0]) if previous else None
    place_covers: dict[str, BundleCover | None] = dict(cache.places) if cache else {}
    city_covers = {c.city_code: c for c in cache.cities} if cache else {}
    checked = set(cache.checked_cities) if cache else set()
    fetcher = fetcher or WikimediaFetcher()

    todo = [q for q in qids if q not in place_covers]
    images: dict[str, str] = {}
    for batch in _chunks(todo, QID_BATCH):
        images.update(parse_place_images(fetcher.sparql(places_query(batch))))

    city_images: dict[str, list[CityImage]] = {}
    for city in cities:
        if city.code in checked:
            continue
        city_images[city.code] = parse_city_images(fetcher.sparql(city_query(city)))

    files = [*images.values(), *(c.file for cands in city_images.values() for c in cands)]
    found = commons_covers(fetcher, files) if files else {}

    for qid in todo:
        file = images.get(qid)
        place_covers[qid] = found.get(file_key(file)) if file else None
    for code, candidates in city_images.items():
        checked.add(code)
        city_covers.pop(code, None)
        # The best known item's own photo first, then its banner, then the next item's.
        for cand in candidates:
            cover = found.get(file_key(cand.file))
            if cover:
                city_covers[code] = BundleCityCover(
                    city_code=code, qid=cand.qid, property=cand.property, cover=cover
                )
                break

    result = CoversFile(
        fetched_at=fetched_at or _utc_now(),
        places=dict(sorted(place_covers.items(), key=lambda kv: int(kv[0][1:]))),
        cities=sorted(city_covers.values(), key=lambda c: c.city_code),
        checked_cities=sorted(checked),
    )
    path = covers_file(out, date)
    write_json(path, result.model_dump(mode="json"))
    with_cover = sum(1 for q in qids if result.places.get(q))
    log.info(
        "covers %s: %d of %d places and %d of %d cities have a cover (%d places and %d cities looked up)",
        path,
        with_cover,
        len(qids),
        sum(1 for c in result.cities if c.city_code in {x.code for x in cities}),
        len(cities),
        len(todo),
        len(city_images),
    )
    return path, result
