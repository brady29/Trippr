"""What each quality rule means, and how a list of checks is run (docs/data-platform-spec.md, Feature 7).

The staging checks (checks.py), the stay checks (stay/checks.py), curation and the bundle checks
(bundle_checks.py, bundle_stay.py) all take their definitions from here, so "the same name", "within
50 m", "a registered licence", "inside the country" and "the count moved too much" each mean one thing.
The stages still execute the rules their own way (SQL over Parquet for volume, Python over the bundle's
rows): what is shared is the definition, as a function, a registered DuckDB function or a SQL fragment.

Where stages differ on purpose, the difference is a named argument of the one rule:

- `share_status(max_share=..., warn_on_any=...)`: a stage tolerates a small share of bad rows (and may
  warn about any); the bundle passes `max_share=0`, so one bad row fails it.
- `count_status(outside=...)`: a stage fails when a count moves more than the tolerance; the bundle warns.
"""

from __future__ import annotations

import logging
import math
import unicodedata
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from .cities import EARTH_RADIUS_KM, Country, haversine_km
from .layout import read_json, write_json

if TYPE_CHECKING:
    import duckdb

    from .registry import Registry

Status = Literal["pass", "fail", "warn", "info"]


@dataclass
class CheckResult:
    name: str
    status: Status
    detail: str
    data: dict[str, Any] = field(default_factory=dict)


# --- the same name within 50 m -----------------------------------------------------------------------

DUPLICATE_RADIUS_M = 50.0
NAME_KEY_SQL_FUNCTION = "duplicate_name_key"  # registered on every connection by duck.connect()


def duplicate_name_key(name: str | None) -> str | None:
    """The key two names share when they are "the same name": Unicode NFKC, case-folded, whitespace
    collapsed. Case folding is wider than lower(): "Straße" and "STRASSE" share a key.

    Not similarity.name_key, the matcher's looser key (it also drops punctuation and accents to find
    candidate pairs): a duplicate rule that fails a run needs the stricter reading."""
    if name is None:
        return None
    return " ".join(unicodedata.normalize("NFKC", name).casefold().split())


def register_name_key(con: duckdb.DuckDBPyConnection) -> None:
    con.create_function(
        NAME_KEY_SQL_FUNCTION, duplicate_name_key, ["VARCHAR"], "VARCHAR", null_handling="special"
    )


def with_name_key_sql(relation: str) -> str:
    """`relation` with a `duplicate_name_key` column, so the key is computed once per row, not once per pair."""
    return f"(SELECT *, {NAME_KEY_SQL_FUNCTION}(name) AS duplicate_name_key FROM {relation})"


def same_name_nearby_sql(a: str, b: str) -> str:
    """SQL predicate: rows `a` and `b` (from with_name_key_sql) are in the same city, have the same name
    and are within DUPLICATE_RADIUS_M. There is no degree prefilter: a fixed longitude window is narrower
    than 50 m at high latitudes, and the equality on city and name already keeps the pairs few."""
    return (
        f"{a}.city_code = {b}.city_code AND {a}.duplicate_name_key = {b}.duplicate_name_key "
        f"AND 1000 * hav_km({a}.lat, {a}.lon, {b}.lat, {b}.lon) <= {DUPLICATE_RADIUS_M}"
    )


def same_name_nearby(
    name_a: str, lat_a: float, lon_a: float, name_b: str, lat_b: float, lon_b: float
) -> bool:
    """The Python form of same_name_nearby_sql, for two places already known to be in the same city."""
    return (
        duplicate_name_key(name_a) == duplicate_name_key(name_b)
        and haversine_km(lat_a, lon_a, lat_b, lon_b) * 1000 <= DUPLICATE_RADIUS_M
    )


def longitude_window_deg(lat: float, radius_m: float = DUPLICATE_RADIUS_M) -> float:
    """Degrees of longitude that span `radius_m` at latitude `lat` (for anyone who does need a prefilter)."""
    return math.degrees(radius_m / 1000 / (EARTH_RADIUS_KM * math.cos(math.radians(lat))))


# --- shares of bad rows ------------------------------------------------------------------------------


def share(part: float, total: float) -> float:
    """part / total, and 0 when there is nothing to take a share of."""
    return part / total if total else 0.0


def share_status(bad: int, total: int, *, max_share: float = 0.0, warn_on_any: bool = False) -> Status:
    """Fail when more than `max_share` of the rows are bad. `max_share=0` fails on any bad row (the
    bundle's rule); with a tolerance, `warn_on_any` turns a tolerated handful into a warning."""
    if bad and share(bad, total) > max_share:
        return "fail"
    return "warn" if bad and warn_on_any else "pass"


# --- inside the city and the country -----------------------------------------------------------------

RADIUS_SLACK_KM = 0.01  # rounding room on the city radius
COUNTRY_BBOX_MARGIN_DEG = 0.05
# The share of rows allowed outside their country's box, per table (the bundle allows none).
MAX_OUTSIDE_COUNTRY_SHARE = 0.001  # staged places and hotels
MAX_OUTSIDE_COUNTRY_SHARE_AIRBNB = 0.005  # listings: Inside Airbnb scrapes a region, not a country


def in_country_box(lat: float, lon: float, box: Country) -> bool:
    m = COUNTRY_BBOX_MARGIN_DEG
    return box.min_lon - m <= lon <= box.max_lon + m and box.min_lat - m <= lat <= box.max_lat + m


def load_countries_table(con: duckdb.DuckDBPyConnection, countries: Mapping[str, Country]) -> None:
    con.execute(
        "CREATE OR REPLACE TABLE countries "
        "(iso VARCHAR, min_lon DOUBLE, min_lat DOUBLE, max_lon DOUBLE, max_lat DOUBLE)"
    ).fetchall()
    if countries:
        con.executemany(
            "INSERT INTO countries VALUES (?, ?, ?, ?, ?)",
            [[c.iso, c.min_lon, c.min_lat, c.max_lon, c.max_lat] for c in countries.values()],
        )


def outside_country_box_sql(row: str, box: str) -> str:
    """SQL predicate, the negation of in_country_box: `row` has lat/lon, `box` is a `countries` row."""
    m = COUNTRY_BBOX_MARGIN_DEG
    return (
        f"({row}.lon NOT BETWEEN {box}.min_lon - {m} AND {box}.max_lon + {m} "
        f"OR {row}.lat NOT BETWEEN {box}.min_lat - {m} AND {box}.max_lat + {m})"
    )


def outside_city_radius_sql(row: str, city: str) -> str:
    return f"hav_km({row}.lat, {row}.lon, {city}.lat, {city}.lon) > {city}.radius_km + {RADIUS_SLACK_KM}"


def in_city_radius(lat: float, lon: float, city_lat: float, city_lon: float, radius_km: float) -> bool:
    return haversine_km(lat, lon, city_lat, city_lon) <= radius_km + RADIUS_SLACK_KM


# --- licences ----------------------------------------------------------------------------------------

LICENCE_SEPARATOR = " AND "


def licence_parts(expression: str | None) -> set[str]:
    """The licence ids in an expression: "ODbL-1.0 AND CC0-1.0" is {"ODbL-1.0", "CC0-1.0"}."""
    return {part.strip() for part in (expression or "").split(LICENCE_SEPARATOR) if part.strip()}


def licence_parts_sql(expression: str) -> str:
    """licence_parts as a SQL list expression over the column or expression `expression`."""
    parts = f"list_transform(string_split({expression}, '{LICENCE_SEPARATOR}'), lambda part: trim(part))"
    return f"list_filter({parts}, lambda part: part <> '')"


def licence_missing(expression: str | None) -> bool:
    return not (expression or "").strip()


def unregistered_licences(
    registry: Registry, used: Iterable[tuple[str, str | None]]
) -> tuple[set[str], set[str]]:
    """For (source, licence expression) pairs: the sources that are not in sources.yaml, and the
    "source:licence" ids that the registry does not list for that source. A missing licence is not
    reported here (see licence_missing): presence and registration are separate checks."""
    unknown: set[str] = set()
    unlisted: set[str] = set()
    for source, expression in used:
        entry = registry.sources.get(source)
        if entry is None:
            unknown.add(source)
            continue
        unlisted |= {f"{source}:{part}" for part in licence_parts(expression) - entry.licence_ids()}
    return unknown, unlisted


def registered_licence_ids(registry: Registry) -> set[str]:
    """Every licence id any source is registered with (for records that merge several sources)."""
    return {lic for entry in registry.sources.values() for lic in entry.licence_ids()}


# --- counts against the previous run -----------------------------------------------------------------

# The spec's ±40% of the last run; counts below ROW_COUNT_MIN_ROWS in both runs only warn, since small
# counts swing a lot.
ROW_COUNT_TOLERANCE = 0.40
ROW_COUNT_MIN_ROWS = 100


def count_change(current: int, previous: int) -> float:
    """The relative change; from zero, anything is +100% and nothing is no change."""
    if previous:
        return (current - previous) / previous
    return 0.0 if current == 0 else 1.0


def count_status(
    current: int, previous: int, *, outside: Status = "fail", min_rows: int | None = None
) -> tuple[Status, float]:
    """(status, change) for one count. Within the tolerance passes; beyond it the status is `outside`
    ("fail" for a stage, "warn" for the bundle), softened to "warn" when both counts are small."""
    change = count_change(current, previous)
    if abs(change) <= ROW_COUNT_TOLERANCE:
        return "pass", change
    floor = ROW_COUNT_MIN_ROWS if min_rows is None else min_rows
    return (outside if max(current, previous) >= floor else "warn"), change


def counts_vs_previous(
    current: Mapping[str, Mapping[str, int]],
    baseline: Mapping[str, Any] | None,
    *,
    prefix: str,
    group: str,
    what: str,
    run: str,
) -> list[CheckResult]:
    """Compare per-`group`/city counts with the baseline report's `counts`. `prefix` names the results
    (`<prefix>.vs_previous`, `<prefix>.small_cities`); `what` and `run` word the detail."""
    previous = (baseline or {}).get("counts")
    if not previous:
        return [
            CheckResult(
                f"{prefix}.vs_previous", "info", f"no previous {run}; counts recorded as the baseline"
            )
        ]
    failures, warnings, compared = [], [], 0
    for key, cities in current.items():
        for city, n in cities.items():
            before = previous.get(key, {}).get(city)
            if before is None:
                continue
            compared += 1
            status, change = count_status(n, before)
            if status == "pass":
                continue
            entry = {group: key, "city": city, "previous": before, "current": n, "change": round(change, 3)}
            (failures if status == "fail" else warnings).append(entry)
    base = f"{compared} {what} compared with the {run} of {(baseline or {}).get('run_date')}"
    results = [
        CheckResult(
            f"{prefix}.vs_previous",
            "fail",
            f"{len(failures)} outside ±{ROW_COUNT_TOLERANCE:.0%}; {base}",
            {"outside": failures},
        )
        if failures
        else CheckResult(f"{prefix}.vs_previous", "pass", f"all within ±{ROW_COUNT_TOLERANCE:.0%}; {base}")
    ]
    if warnings:
        results.append(
            CheckResult(
                f"{prefix}.small_cities",
                "warn",
                f"{len(warnings)} small counts moved more than ±{ROW_COUNT_TOLERANCE:.0%}",
                {"outside": warnings},
            )
        )
    return results


def latest_passed(
    candidates: Iterable[tuple[str, Path]],
    before: str,
    *,
    passed: Callable[[dict[str, Any]], bool] = lambda doc: bool(doc.get("passed")),
) -> dict[str, Any] | None:
    """The newest document dated earlier than `before` that passed its checks. `candidates` are
    (date, path) pairs; paths that do not exist are skipped."""
    for _, path in sorted(((d, p) for d, p in candidates if d < before), reverse=True):
        if path.is_file():
            doc = read_json(path)
            if passed(doc):
                return doc
    return None


# --- the runner --------------------------------------------------------------------------------------

Check = Callable[[], "Iterable[CheckResult]"]


def named(name: str, check: Check) -> Check:
    """`check` under the name a crash is reported as (by default the function's own name)."""
    check.__name__ = name  # type: ignore[attr-defined]
    return check


@dataclass
class CheckReport:
    """Where a stage's check results are written, and what goes beside them."""

    path: Path
    run_date: str
    baseline: Mapping[str, Any] | None = None
    counts: Mapping[str, Any] = field(default_factory=dict)


@dataclass
class CheckRun:
    passed: bool
    results: list[CheckResult]

    def failed(self) -> list[str]:
        return [r.name for r in self.results if r.status == "fail"]


def verdict(results: Iterable[CheckResult]) -> bool:
    """A run passes when no check failed; warnings and notes do not fail it."""
    return not any(r.status == "fail" for r in results)


def run_checks(
    checks: Sequence[Check],
    *,
    log: logging.Logger,
    report: CheckReport | None = None,
) -> CheckRun:
    """Run each check in order, then decide, log and (with `report`) write the outcome.

    A check takes no arguments (bind its inputs with functools.partial) and returns CheckResults. A check
    that raises is a failed check, named after the function, and the rest still run.
    """
    results: list[CheckResult] = []
    for check in checks:
        name = getattr(check, "__name__", None) or getattr(getattr(check, "func", None), "__name__", "check")
        try:
            results.extend(check())
        except Exception as exc:  # a crashing check is a failed check
            log.exception("check %s crashed", name)
            results.append(CheckResult(name, "fail", f"check crashed: {exc}"))
    passed = verdict(results)
    if report is not None:
        write_json(
            report.path,
            {
                "run_date": report.run_date,
                "passed": passed,
                "baseline_run_date": (report.baseline or {}).get("run_date"),
                "counts": report.counts,
                "results": [asdict(r) for r in results],
            },
        )
    for r in results:
        log.log(
            logging.ERROR if r.status == "fail" else logging.INFO, "[%s] %s: %s", r.status, r.name, r.detail
        )
    return CheckRun(passed=passed, results=results)
