"""Check the picks (seed/picks/<CITY>.json, docs/picks.md) against Overture Maps places.

The picks were written from what an AI model knows, so each one is looked for in Overture near where its author
put it: a place whose name matches is the confirmation, and its pin replaces the author's. A pick that is not
found keeps the author's approximate pin and is marked ``"verified": null`` for a person to look at.

    uv run python -m gadaboo_data picks-verify --cities LIS,OPO
    uv run python -m gadaboo_data picks-verify --cities all --report out/picks-verify.json

Reading Overture uses DuckDB's httpfs like the extract stage (``--reader duckdb``, the default) or pyarrow's S3
file system (``--reader pyarrow``, when pyarrow is installed). Only the row groups around each pick are read.
"""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .settings import SEED_DIR
from .similarity import name_similarity

log = logging.getLogger(__name__)

PLACES_PATH = "overturemaps-us-west-2/release/{release}/theme=places/type=place/"
RELEASES_URL = (
    "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/"
)
EARTH_RADIUS_M = 6_371_000.0

# How far from the author's pin a match may be, and how alike the names must be. A close match needs less.
SEARCH_RADIUS_M = 2_500.0
DAY_TRIP_RADIUS_M = 5_000.0
NAME_MIN = 0.92
NEAR_M = 800.0
NEAR_NAME_MIN = 0.8


@dataclass(frozen=True)
class Candidate:
    id: str
    names: tuple[str, ...]
    lat: float
    lon: float
    confidence: float
    category: str | None


@dataclass(frozen=True)
class Match:
    candidate: Candidate
    similarity: float
    distance_m: float


def metres(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p = math.pi / 180
    h = (
        math.sin((lat2 - lat1) * p / 2) ** 2
        + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lon2 - lon1) * p / 2) ** 2
    )
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(h))


def bbox(lat: float, lon: float, radius_m: float) -> tuple[float, float, float, float]:
    """(min_lon, min_lat, max_lon, max_lat) around a point."""
    dlat = radius_m / 111_320.0
    dlon = radius_m / (111_320.0 * max(math.cos(math.radians(lat)), 0.01))
    return (lon - dlon, lat - dlat, lon + dlon, lat + dlat)


def pick_names(pick: dict[str, Any]) -> list[str]:
    """What a pick may be called: its title, local name, and the first part of its Maps query."""
    names = [pick.get("title"), pick.get("nameLocal"), str(pick.get("mapsQuery") or "").split(",")[0]]
    return [n for n in dict.fromkeys(n.strip() for n in names if n) if n]


def radius_for(pick: dict[str, Any]) -> float:
    return DAY_TRIP_RADIUS_M if pick.get("dayTrip") else SEARCH_RADIUS_M


def best_match(pick: dict[str, Any], candidates: Iterable[Candidate]) -> Match | None:
    """The candidate that is this pick, or None. Name first; distance and Overture's confidence break ties."""
    radius = radius_for(pick)
    names = pick_names(pick)
    best: tuple[float, Match] | None = None
    for c in candidates:
        d = metres(pick["lat"], pick["lon"], c.lat, c.lon)
        if d > radius:
            continue
        sim = max((name_similarity(a, b) for a in names for b in c.names), default=0.0)
        if not (sim >= NAME_MIN or (sim >= NEAR_NAME_MIN and d <= NEAR_M)):
            continue
        rank = sim - 0.25 * d / radius + 0.05 * c.confidence
        if best is None or rank > best[0]:
            best = (rank, Match(c, sim, d))
    return best[1] if best else None


SUGGEST_RADIUS_M = 12_000.0


def suggestions(
    pick: dict[str, Any], candidates: Iterable[Candidate], limit: int = 3
) -> list[dict[str, Any]]:
    """For a pick not found: the Overture places further out whose names come closest, for a person to judge."""
    names = pick_names(pick)
    scored = []
    for c in candidates:
        d = metres(pick["lat"], pick["lon"], c.lat, c.lon)
        if d > SUGGEST_RADIUS_M:
            continue
        sim = max((name_similarity(a, b) for a in names for b in c.names), default=0.0)
        if sim >= 0.6:
            scored.append((sim, -d, c))
    scored.sort(key=lambda t: (t[0], t[1]), reverse=True)
    return [
        {
            "id": c.id,
            "name": c.names[0],
            "score": round(sim, 3),
            "distanceM": round(-negd),
            "lat": c.lat,
            "lon": c.lon,
        }
        for sim, negd, c in scored[:limit]
    ]


def apply_match(pick: dict[str, Any], match: Match | None, release: str) -> dict[str, Any]:
    """The pick with Overture's pin and a `verified` record, or `verified: null` when it was not found."""
    out = dict(pick)
    if match is None:
        out["verified"] = None
        return out
    c = match.candidate
    out["lat"], out["lon"] = round(c.lat, 5), round(c.lon, 5)
    out["verified"] = {
        "source": "overture",
        "id": c.id,
        "name": c.names[0] if c.names else None,
        "distanceM": round(match.distance_m),
        "score": round(match.similarity, 3),
        "release": release,
    }
    return out


def author_pin(pick: dict[str, Any]) -> tuple[float, float]:
    """Where the author put a pick (a verified pick's pin is Overture's; search around the author's)."""
    v = pick.get("verified") or {}
    return (v.get("authorLat", pick["lat"]), v.get("authorLon", pick["lon"]))


# --- Reading Overture ----------------------------------------------------------------------------------------

Reader = Callable[[list[tuple[float, float, float, float]]], list[Candidate]]


def _candidate(row: dict[str, Any]) -> Candidate | None:
    names = row.get("names") or {}
    found = [names.get("primary")]
    common = names.get("common") or {}
    found += list(common.values()) if isinstance(common, dict) else [v for _, v in common]
    clean = tuple(dict.fromkeys(n for n in found if n))
    box = row.get("bbox") or {}
    if not clean or box.get("xmin") is None:
        return None
    return Candidate(
        id=str(row["id"]),
        names=clean,
        lat=float(box["ymin"]),
        lon=float(box["xmin"]),
        confidence=float(row.get("confidence") or 0.0),
        category=row.get("basic_category"),
    )


def pyarrow_reader(release: str) -> Reader:
    import pyarrow.compute as pc  # type: ignore[import-not-found]
    import pyarrow.dataset as ds  # type: ignore[import-not-found]
    import pyarrow.fs as pafs  # type: ignore[import-not-found]

    s3 = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    dataset = ds.dataset(PLACES_PATH.format(release=release), filesystem=s3, format="parquet")

    def read(boxes: list[tuple[float, float, float, float]]) -> list[Candidate]:
        x, y = pc.field("bbox", "xmin"), pc.field("bbox", "ymin")
        expr = None
        for min_lon, min_lat, max_lon, max_lat in boxes:
            one = (x >= min_lon) & (x <= max_lon) & (y >= min_lat) & (y <= max_lat)
            expr = one if expr is None else expr | one
        table = dataset.to_table(columns=["id", "names", "confidence", "basic_category", "bbox"], filter=expr)
        return [c for c in (_candidate(r) for r in table.to_pylist()) if c]

    return read


def duckdb_reader(release: str) -> Reader:
    from .duck import connect, rows

    con = connect(remote=True, s3_region="us-west-2")
    path = f"s3://{PLACES_PATH.format(release=release)}*"

    def read(boxes: list[tuple[float, float, float, float]]) -> list[Candidate]:
        where = " OR ".join(
            f"(bbox.xmin BETWEEN {a} AND {c} AND bbox.ymin BETWEEN {b} AND {d})" for a, b, c, d in boxes
        )
        found = rows(
            con,
            f"SELECT id, names, confidence, basic_category, bbox FROM read_parquet('{path}') WHERE {where}",
        )
        return [c for c in (_candidate(r) for r in found) if c]

    return read


def latest_release() -> str:
    import re
    import urllib.request

    with urllib.request.urlopen(RELEASES_URL, timeout=30) as res:
        body = res.read().decode()
    releases = sorted(re.findall(r"<Prefix>release/([^/<]+)/</Prefix>", body))
    if not releases:
        raise RuntimeError("no Overture releases listed")
    return releases[-1]


# --- Files ---------------------------------------------------------------------------------------------------


def picks_files(seed_dir: Path, cities: str) -> list[Path]:
    files = sorted((seed_dir / "picks").glob("*.json"))
    if cities in ("", "all"):
        return files
    wanted = {c.strip().upper() for c in cities.split(",") if c.strip()}
    return [f for f in files if f.stem in wanted]


def verify_file(
    path: Path, read: Reader, release: str, *, only_unverified: bool = False, suggest: bool = False
) -> dict[str, Any]:
    """Check one city's picks and write the file back. Returns the city's counts and its unmatched picks."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    picks = doc.get("picks", [])
    todo = [p for p in picks if not (only_unverified and p.get("verified"))]
    boxes = []
    for p in todo:
        lat, lon = author_pin(p)
        boxes.append(bbox(lat, lon, radius_for(p)))
    candidates = read(boxes) if boxes else []
    log.info("%s: %d picks, %d Overture places nearby", doc.get("city"), len(todo), len(candidates))
    out, missed = [], []
    todo_ids = {p["id"] for p in todo}
    for p in picks:
        if p["id"] not in todo_ids:
            out.append(p)
            continue
        lat, lon = author_pin(p)
        probe = {**p, "lat": lat, "lon": lon}
        checked = apply_match(probe, best_match(probe, candidates), release)
        if checked["verified"]:
            checked["verified"]["authorLat"], checked["verified"]["authorLon"] = lat, lon
        else:
            missed.append({"id": p["id"], "title": p["title"], "category": p["category"]})
        out.append(checked)
    if suggest and missed:
        by_id = {p["id"]: p for p in picks}
        wide = read([bbox(*author_pin(by_id[m["id"]]), SUGGEST_RADIUS_M) for m in missed])
        for m in missed:
            lat, lon = author_pin(by_id[m["id"]])
            m["suggestions"] = suggestions({**by_id[m["id"]], "lat": lat, "lon": lon}, wide)
    doc["picks"] = out
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {
        "city": doc.get("city"),
        "picks": len(picks),
        "verified": sum(1 for p in out if p.get("verified")),
        "missed": missed,
    }


def run(
    *,
    cities: str = "all",
    seed_dir: Path = SEED_DIR,
    reader: str = "duckdb",
    release: str | None = None,
    only_unverified: bool = False,
    suggest: bool = False,
    report: Path | None = None,
) -> dict[str, Any]:
    release = release or latest_release()
    read = pyarrow_reader(release) if reader == "pyarrow" else duckdb_reader(release)
    results = [
        verify_file(f, read, release, only_unverified=only_unverified, suggest=suggest)
        for f in picks_files(seed_dir, cities)
    ]
    total = sum(r["picks"] for r in results)
    verified = sum(r["verified"] for r in results)
    summary = {
        "release": release,
        "cities": len(results),
        "picks": total,
        "verified": verified,
        "results": results,
    }
    log.info("picks-verify: %d of %d picks found in Overture %s", verified, total, release)
    if report:
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary
