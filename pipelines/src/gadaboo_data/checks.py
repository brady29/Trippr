"""Data quality checks on the staged Parquet (docs/data-platform-spec.md, Feature 7).

Each check is a plain function taking a DuckDB connection with a `staged` view and a CheckContext,
returning one or more CheckResults. Any "fail" fails the run (the CLI exits non-zero). What the shared
rules mean (same name, licences, the country box, counts against the last run) and how the list is run
live in quality.py.
"""

from __future__ import annotations

import json
import logging
import shutil
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any, Literal

import duckdb

from .cities import City, Country, load_cities, load_countries
from .duck import connect, rows, run, scalar, sql_str
from .layout import (
    DATE_RE,
    checks_file,
    eval_file,
    golden_file,
    latest_json,
    links_file,
    read_json,
    reports_dir,
    staged_file,
    staged_sources,
)
from .quality import (
    DUPLICATE_RADIUS_M,
    MAX_OUTSIDE_COUNTRY_SHARE,
    CheckReport,
    CheckResult,
    Status,
    counts_vs_previous,
    latest_passed,
    licence_parts,
    load_countries_table,
    named,
    outside_city_radius_sql,
    outside_country_box_sql,
    registered_licence_ids,
    same_name_nearby_sql,
    share,
    share_status,
    unregistered_licences,
    with_name_key_sql,
)
from .quality import run_checks as run_check_list
from .registry import Registry
from .schema import STAGED_COLUMNS
from .settings import CONFIG_DIR, data_bucket
from .staging import load_cities_table
from .taxonomy import load_taxonomy

log = logging.getLogger(__name__)

REQUIRED_FIELDS = (
    "source",
    "source_id",
    "name",
    "category_source",
    "category",
    "lat",
    "lon",
    "city_code",
    "licence",
    "fetched_at",
    "raw_ref",
)
REPORTED_FIELDS = ("name_local", "name_en", "address", "website", "phone")


@dataclass
class CheckContext:
    registry: Registry
    cities: dict[str, City]
    countries: dict[str, Country]
    taxonomy: set[str]
    baseline: dict[str, Any] | None = None  # the previous good run's report JSON


def check_schema(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    actual = {r["column_name"]: r["column_type"] for r in rows(con, "DESCRIBE staged")}
    expected = STAGED_COLUMNS
    missing = [c for c in expected if c not in actual]
    extra = [c for c in actual if c not in expected]
    wrong = [c for c in expected if c in actual and _norm_type(actual[c]) != _norm_type(expected[c])]
    if missing or extra or wrong:
        return [CheckResult("schema", "fail", f"missing {missing}, unexpected {extra}, wrong type {wrong}")]
    return [CheckResult("schema", "pass", f"{len(expected)} columns match staged_place")]


def _norm_type(t: str) -> str:
    return t.replace('"', "").replace(" ", "").upper()


def check_row_counts(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    current = counts_by_source_city(con)
    results = []
    empty_sources = [s for s, cities in current.items() if sum(cities.values()) == 0]
    if empty_sources:
        results.append(CheckResult("row_counts.non_empty", "fail", f"no staged rows for {empty_sources}"))
    results += counts_vs_previous(
        current,
        ctx.baseline,
        prefix="row_counts",
        group="source",
        what="source/city counts",
        run="run",
    )
    return results


def check_null_rates(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    exprs = ", ".join(
        f"avg(CASE WHEN {c} IS NULL OR CAST({c} AS VARCHAR) = '' THEN 1 ELSE 0 END) AS {c}"
        for c in (*REQUIRED_FIELDS, *REPORTED_FIELDS)
    )
    by_source = {
        r.pop("source_key"): r
        for r in rows(
            con, f"SELECT source AS source_key, {exprs} FROM staged GROUP BY source ORDER BY source_key"
        )
    }
    results = []
    bad = {s: {c: v for c, v in r.items() if c in REQUIRED_FIELDS and v} for s, r in by_source.items()}
    bad = {s: v for s, v in bad.items() if v}
    if bad:
        results.append(
            CheckResult("null_rates.required", "fail", f"nulls in required fields: {bad}", {"rates": bad})
        )
    else:
        results.append(
            CheckResult("null_rates.required", "pass", f"no nulls in {', '.join(REQUIRED_FIELDS)}")
        )
    reported = {s: {c: round(r[c], 4) for c in REPORTED_FIELDS} for s, r in by_source.items()}
    detail = "; ".join(
        f"{s}: " + ", ".join(f"{c} {v:.0%}" for c, v in rates.items()) for s, rates in reported.items()
    )
    results.append(CheckResult("null_rates.optional", "info", f"null share: {detail}", {"rates": reported}))
    return results


def check_coordinates(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    load_countries_table(con, ctx.countries)
    load_cities_table(con, ctx.cities.values(), ctx.countries)
    total = scalar(con, "SELECT count(*) FROM staged") or 0
    outside_radius = rows(
        con,
        f"""SELECT s.city_code, count(*) n FROM staged s LEFT JOIN cities c ON c.code = s.city_code
            WHERE c.code IS NULL OR {outside_city_radius_sql("s", "c")}
            GROUP BY 1 ORDER BY n DESC""",
    )
    outside_country = rows(
        con,
        f"""SELECT s.city_code, count(*) n FROM staged s
            JOIN cities c ON c.code = s.city_code LEFT JOIN countries k ON k.iso = c.country
            WHERE k.iso IS NULL OR {outside_country_box_sql("s", "k")}
            GROUP BY 1 ORDER BY n DESC""",
    )
    results = []
    n_radius = sum(r["n"] for r in outside_radius)
    results.append(
        CheckResult(
            "coordinates.city_radius",
            "fail",
            f"{n_radius} rows outside their city's radius",
            {"by_city": outside_radius},
        )
        if n_radius
        else CheckResult("coordinates.city_radius", "pass", f"all {total} rows inside their city's radius")
    )
    n_country = sum(r["n"] for r in outside_country)
    outside_share = share(n_country, total)
    # A stage tolerates a small share outside the box (and warns about any); the bundle allows none.
    status = share_status(n_country, total, max_share=MAX_OUTSIDE_COUNTRY_SHARE, warn_on_any=True)
    results.append(
        CheckResult(
            "coordinates.country_bbox",
            status,
            f"{n_country} rows ({outside_share:.3%}) outside the country's bounding box "
            f"(limit {MAX_OUTSIDE_COUNTRY_SHARE:.1%})",
            {"by_city": outside_country},
        )
    )
    return results


def check_licences(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    used = [(r["source"], r["licence"]) for r in rows(con, "SELECT DISTINCT source, licence FROM staged")]
    missing = scalar(
        con,
        "SELECT count(*) FROM staged WHERE licence IS NULL OR trim(licence) = ''",
    )
    unknown, unlisted = unregistered_licences(ctx.registry, used)
    unregistered = sorted({f"{s}:{lic}" for s, lic in used if s in unknown} | unlisted)
    results = [
        CheckResult("licence.present", "fail", f"{missing} rows without a licence")
        if missing
        else CheckResult("licence.present", "pass", "every row has a licence")
    ]
    results.append(
        CheckResult("licence.registered", "fail", f"licences not in sources.yaml: {unregistered}")
        if unregistered
        else CheckResult(
            "licence.registered",
            "pass",
            "licences in use: " + ", ".join(sorted({part for _, lic in used for part in licence_parts(lic)})),
        )
    )
    return results


def check_duplicates(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    dupes = rows(
        con,
        "SELECT source, source_id, count(*) n FROM staged GROUP BY ALL HAVING count(*) > 1 ORDER BY n DESC LIMIT 10",
    )
    if dupes:
        return [
            CheckResult(
                "duplicates.source_id", "fail", f"{len(dupes)}+ duplicate source ids", {"examples": dupes}
            )
        ]
    return [CheckResult("duplicates.source_id", "pass", "no duplicate source ids")]


def check_categories(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    used = [r[0] for r in run(con, "SELECT DISTINCT category FROM staged")]
    unknown = sorted(c for c in used if c not in ctx.taxonomy)
    if unknown:
        return [CheckResult("categories.in_taxonomy", "fail", f"categories not in taxonomy.csv: {unknown}")]
    return [CheckResult("categories.in_taxonomy", "pass", f"{len(used)} taxonomy categories in use")]


MAX_CLUSTER_SPREAD_M = 500.0
SPREAD_SLACK_M = 1.0
MIN_ER_PRECISION = 0.95
MIN_ER_RECALL = 0.85
MAX_DUPLICATE_GOLDEN_SHARE = 0.005


def check_golden_licences(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    """Golden records (the `golden` view) keep a licence list that is covered by the registry."""
    results: list[CheckResult] = []
    no_licence = scalar(con, "SELECT count(*) FROM golden WHERE licences IS NULL OR len(licences) = 0")
    inconsistent = scalar(con, "SELECT count(*) FROM golden WHERE n_records <> len(sources)")
    licences_used = sorted(
        r["licence"] for r in rows(con, "SELECT DISTINCT unnest(licences) AS licence FROM golden")
    )
    unregistered = sorted(
        {part for lic in licences_used for part in licence_parts(lic)} - registered_licence_ids(ctx.registry)
    )
    if no_licence or inconsistent or unregistered:
        results.append(
            CheckResult(
                "match.golden_licences",
                "fail",
                f"{no_licence} golden records without a licence list, {inconsistent} with an inconsistent "
                f"sources list, licences not in sources.yaml: {unregistered}",
            )
        )
    else:
        results.append(
            CheckResult(
                "match.golden_licences",
                "pass",
                "every golden record lists its sources and licences (" + ", ".join(licences_used) + ")",
            )
        )
    return results


def check_duplicate_golden(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    """No two golden records within 50 m with the same name (spec, Feature 7), on the `golden` view."""
    results: list[CheckResult] = []
    total = scalar(con, "SELECT count(*) FROM golden") or 0
    dup = scalar(
        con,
        f"""SELECT count(DISTINCT a.golden_id)
            FROM {with_name_key_sql("golden")} a JOIN {with_name_key_sql("golden")} b
              ON {same_name_nearby_sql("a", "b")} AND a.golden_id < b.golden_id""",
    )
    dup_share = share(dup, total)
    results.append(
        CheckResult(
            "match.duplicate_golden",
            # the match stage may leave a few (curation folds them); the bundle's own check allows none
            share_status(dup, total, max_share=MAX_DUPLICATE_GOLDEN_SHARE, warn_on_any=True),
            f"{dup} golden records ({dup_share:.2%}) have another golden record within "
            f"{DUPLICATE_RADIUS_M:.0f} m with the same name "
            f"(limit {MAX_DUPLICATE_GOLDEN_SHARE:.1%})",
        )
    )
    return results


def check_match(con: duckdb.DuckDBPyConnection, ctx: CheckContext, out: Path, date: str) -> list[CheckResult]:
    """Checks on matched/<date>/: spread, link integrity, golden licences, duplicates and the ER eval."""
    if not golden_file(out, date).is_file() or not links_file(out, date).is_file():
        return []
    run(
        con,
        f"CREATE OR REPLACE VIEW links AS SELECT * FROM read_parquet({sql_str(links_file(out, date).as_posix())})",
    )
    run(
        con,
        f"CREATE OR REPLACE VIEW golden AS SELECT * FROM read_parquet({sql_str(golden_file(out, date).as_posix())})",
    )
    results: list[CheckResult] = []

    # no cluster wider than 500 m
    run(
        con,
        """CREATE OR REPLACE TEMP TABLE member_xy AS
           SELECT l.cluster_id, l.record_id, s.lat, s.lon FROM links l
           JOIN staged s ON s.source = l.source AND s.source_id = l.source_id
           WHERE l.cluster_id IN (SELECT cluster_id FROM links GROUP BY 1 HAVING count(*) > 1)""",
    )
    wide = rows(
        con,
        f"""SELECT a.cluster_id, max(1000 * hav_km(a.lat, a.lon, b.lat, b.lon)) AS spread_m
            FROM member_xy a JOIN member_xy b ON a.cluster_id = b.cluster_id AND a.record_id < b.record_id
            GROUP BY 1 HAVING max(1000 * hav_km(a.lat, a.lon, b.lat, b.lon)) > {MAX_CLUSTER_SPREAD_M + SPREAD_SLACK_M}
            ORDER BY 2 DESC LIMIT 10""",
    )
    results.append(
        CheckResult(
            "match.cluster_spread",
            "fail",
            f"{len(wide)}+ clusters wider than {MAX_CLUSTER_SPREAD_M:.0f} m",
            {"examples": wide},
        )
        if wide
        else CheckResult(
            "match.cluster_spread", "pass", f"no cluster wider than {MAX_CLUSTER_SPREAD_M:.0f} m"
        )
    )

    # every link points at an existing record, every record has one link, every cluster has a golden record
    problems = {
        "dangling_links": scalar(
            con,
            "SELECT count(*) FROM links l LEFT JOIN staged s ON s.source = l.source AND s.source_id = l.source_id "
            "WHERE s.source_id IS NULL",
        ),
        "records_without_link": scalar(
            con,
            "SELECT count(*) FROM staged s LEFT JOIN links l ON s.source = l.source AND s.source_id = l.source_id "
            "WHERE l.record_id IS NULL",
        ),
        "records_linked_twice": scalar(
            con, "SELECT count(*) FROM (SELECT record_id FROM links GROUP BY 1 HAVING count(*) > 1)"
        ),
        "links_without_golden": scalar(
            con,
            "SELECT count(*) FROM links l LEFT JOIN golden g ON g.golden_id = l.cluster_id WHERE g.golden_id IS NULL",
        ),
    }
    bad = {k: v for k, v in problems.items() if v}
    results.append(
        CheckResult("match.links", "fail", f"link problems: {bad}", problems)
        if bad
        else CheckResult("match.links", "pass", "every link points at an existing record and cluster")
    )

    results += check_golden_licences(con, ctx)
    results += check_duplicate_golden(con, ctx)

    # entity-resolution quality on the labelled pairs
    if eval_file(out, date).is_file():
        ev = read_json(eval_file(out, date))
        at = ev["at_threshold"]
        detail = (
            f"precision {at['precision']:.1%} (target {MIN_ER_PRECISION:.0%}), recall {at['recall']:.1%} "
            f"(target {MIN_ER_RECALL:.0%}) on {ev['pairs_labelled']} labelled pairs"
        )
        status: Status = (
            "fail"
            if at["precision"] < MIN_ER_PRECISION
            else ("warn" if at["recall"] < MIN_ER_RECALL else "pass")
        )
        results.append(CheckResult("match.eval", status, detail, {"at_threshold": at}))
    else:
        results.append(CheckResult("match.eval", "info", "no entity-resolution eval for this run"))
    return results


CHECKS: list[Callable[[duckdb.DuckDBPyConnection, CheckContext], list[CheckResult]]] = [
    check_schema,
    check_row_counts,
    check_null_rates,
    check_coordinates,
    check_licences,
    check_duplicates,
    check_categories,
]


def counts_by_source_city(con: duckdb.DuckDBPyConnection) -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    for source, city, n in run(
        con, "SELECT source, city_code, count(*) FROM staged GROUP BY ALL ORDER BY ALL"
    ):
        out.setdefault(source, {})[city] = n
    return out


def open_staged(paths: list[Path]) -> duckdb.DuckDBPyConnection:
    con = connect()
    files = ", ".join(sql_str(p.as_posix()) for p in paths)
    run(con, f"CREATE VIEW staged AS SELECT * FROM read_parquet([{files}], union_by_name = true)")
    return con


def run_checks(con: duckdb.DuckDBPyConnection, ctx: CheckContext) -> list[CheckResult]:
    """The staged checks alone, with no report (check() below is the stage)."""
    return run_check_list([partial(c, con, ctx) for c in CHECKS], log=log).results


def find_baseline(out: Path, date: str) -> dict[str, Any] | None:
    """The newest passed run before `date`: a local reports/<date>.json, else the bucket's latest.json."""
    reports = reports_dir(out).glob("*.json") if reports_dir(out).is_dir() else []
    local = latest_passed(((p.stem, p) for p in reports if DATE_RE.match(p.stem)), date)
    if local is not None:
        return local
    if latest_json(out).is_file():
        data = read_json(latest_json(out))
        if data.get("run_date", "") < date:
            return data
    bucket = data_bucket()
    gcloud = shutil.which("gcloud")
    if bucket and gcloud:
        proc = subprocess.run(
            [gcloud, "storage", "cat", f"gs://{bucket}/reports/latest.json"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            data = json.loads(proc.stdout)
            if data.get("run_date", "") < date:
                return data
        else:
            log.info("no baseline in gs://%s/reports/latest.json", bucket)
    return None


def check(
    out: Path,
    date: str,
    *,
    registry: Registry,
    config_dir: Path = CONFIG_DIR,
    baseline: dict[str, Any] | Literal["auto"] | None = "auto",
) -> tuple[bool, list[CheckResult]]:
    sources = staged_sources(out, date)
    if not sources:
        raise FileNotFoundError(f"No staged data for {date}; run stage first")
    ctx = CheckContext(
        registry=registry,
        cities={c.code: c for c in load_cities(config_dir=config_dir)},
        countries=load_countries(config_dir),
        taxonomy=set(load_taxonomy(config_dir)),
        baseline=find_baseline(out, date) if baseline == "auto" else baseline,
    )
    con = open_staged([staged_file(out, date, s) for s in sources])
    counts = counts_by_source_city(con)
    outcome = run_check_list(
        [
            *(partial(c, con, ctx) for c in CHECKS),
            named("match", partial(check_match, con, ctx, out, date)),
        ],
        log=log,
        report=CheckReport(checks_file(out, date), date, ctx.baseline, counts),
    )
    con.close()
    return outcome.passed, outcome.results
