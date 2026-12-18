"""Stage 7, bundle: `bundles/<date>/` for the load job (docs/data-platform-spec.md, Architecture).

    places.jsonl.gz   one curated place per line (BundlePlace), ordered by city and rank: what the load job reads
    places.parquet    the same places as the curated layer wrote them, for DuckDB and BigQuery
    sources.json      the source registry entries behind the places (licence, attribution, counts, freshness)
    city_covers.json  optional: a cover photo per city (covers.py), written when the covers step has run; places
                      then carry their own `cover` too
    stay_unit.jsonl.gz, hotels.jsonl.gz (+ Parquet copies)
                      optional: stay analytics units and open-data hotels (bundle_stay.py), written when the
                      stay stages have run for the same date; a bundle without them loads as before
    manifest.json     counts, file checksums and the check results; the load job only takes a bundle whose
                      checks passed

The models here (with bundle_stay.py, bundle_enrichment.py and covers.py) are the bundle's format. The API reads
it with the zod schemas in packages/contracts/src/catalogue.ts and stay.ts; contract.py exports the models as
JSON Schema and a test in packages/contracts holds the zod schemas to that file. The golden test writes a bundle
from the fixtures, and the contracts and API tests load that very bundle.

An optional part (enrichment, stay, covers, a place's cover) that is absent is left out of the JSON, never
written as null (wire.absent_when_none). A row that breaks the format is left out of the bundle and fails the
`contract.rows` check, so a bundle that passed its checks always parses.
"""

from __future__ import annotations

import logging
import os
import shutil
from collections import Counter
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import Field

from . import __version__
from .bundle_checks import BundleCheckContext, bundle_checks
from .bundle_enrichment import (
    ENRICHMENT_FILE,
    ENRICHMENT_PARQUET_FILE,
    BundleEnrichmentSummary,
    eval_scores,
    load_enrichment,
    models_by_use,
    summarise,
    write_enrichment_parquet,
)
from .bundle_stay import BundleStay, build_stay, write_stay
from .cities import load_cities, load_countries
from .covers import BundleCityCover, BundleCover, BundleCoversSummary, CoversFile, find_covers, read_covers
from .curation import CurationConfig, load_curation_config
from .duck import connect, rows, sql_str
from .files import read_jsonl_gz, sha256_file
from .layout import (
    bundle_dir,
    bundles_root,
    checks_file,
    curate_stats_file,
    curated_file,
    dated_dirs,
    read_json,
    report_md,
    stage_stats_file,
    write_json,
)
from .quality import CheckResult, latest_passed, licence_missing, named, run_checks
from .registry import Registry
from .settings import CONFIG_DIR, utc_now, utc_timestamp
from .taxonomy import load_taxonomy
from .wire import (
    BundleFile,
    BundleWriter,
    CheckStatus,
    CityCode,
    Count,
    IsoDay,
    Latitude,
    Longitude,
    Name,
    NonEmpty,
    PlaceId,
    Rejected,
    Unit,
    UtcTimestamp,
    WireModel,
    absent_when_none,
    accept,
    contract_check,
)

log = logging.getLogger(__name__)

FORMAT_VERSION = 1
PLACES_FILE = "places.jsonl.gz"
PARQUET_FILE = "places.parquet"
SOURCES_FILE = "sources.json"
MANIFEST_FILE = "manifest.json"
CITY_COVERS_FILE = "city_covers.json"


class BundlePlaceSource(WireModel):
    source: NonEmpty
    source_id: NonEmpty
    licence: NonEmpty
    fetched_at: UtcTimestamp
    raw_ref: str


class BundlePlace(WireModel):
    id: PlaceId
    golden_id: NonEmpty
    city_code: CityCode
    name: Name
    name_local: str | None
    name_en: str | None
    category: NonEmpty
    # The app's colour tag for the category (taxonomy.TAGS).
    tag: Literal["sport", "tech", "nature", "culture", "food", "other"]
    lat: Latitude
    lon: Longitude
    address: str | None
    website: str | None
    phone: str | None
    opening_hours: str | None
    wikidata_qid: str | None
    description: str | None
    score: float
    rank: int = Field(ge=1)
    n_sources: int = Field(ge=1)
    confidence: Unit | None
    wikidata_sitelinks: Count | None
    wikivoyage_listed: bool | None
    sources: list[BundlePlaceSource] = Field(min_length=1)
    # Its Wikidata P18 photo (covers step).
    cover: BundleCover | None = absent_when_none()


class BundleSourceInfo(WireModel):
    """A registry source as the Data page shows it."""

    id: NonEmpty
    name: str
    url: str
    licence: str
    licence_detail: str | None
    licence_urls: list[str]
    attribution: str
    terms_checked_on: str
    allowed_uses: list[str]
    enabled: bool
    version: str | None
    fetched_at: str | None
    staged_rows: int | None
    places: Count


class BundleCheck(WireModel):
    name: str
    status: CheckStatus
    detail: str
    data: dict[str, Any] = Field(default_factory=dict)


class BundleChecks(WireModel):
    passed: bool
    results: list[BundleCheck]


class BundleCounts(WireModel):
    places: Count
    cities: Count
    by_city: dict[str, int]
    by_category: dict[str, int]
    by_tag: dict[str, int]
    by_source: dict[str, int]
    with_licence: Count
    with_sources: Count


class BundleManifest(WireModel):
    format: Literal[1] = FORMAT_VERSION
    bundle_date: IsoDay
    run_date: IsoDay
    created_at: UtcTimestamp
    pipeline_version: str
    # Always the match stage's output: golden records.
    input: Literal["golden"]
    settings: dict[str, Any]
    files: list[BundleFile]
    counts: BundleCounts
    checks: BundleChecks
    evals: dict[str, Any] = Field(default_factory=dict)
    # Present when the enrich stage has run: counts, model and date of enrichment.jsonl.gz.
    enrichment: BundleEnrichmentSummary | None = absent_when_none()
    # Present only when the stay stages ran for this date.
    stay: BundleStay | None = absent_when_none()
    # Present only when the covers step ran before the bundle.
    covers: BundleCoversSummary | None = absent_when_none()


# --- writing ------------------------------------------------------------------------------------


def load_places(parquet: Path, *, rejected: list[Rejected] | None = None) -> list[BundlePlace]:
    """The curated layer as bundle places, ordered by city and rank. A place that breaks the bundle format is
    left out and noted in `rejected` (raised when there is no list)."""
    con = connect()
    out: list[BundlePlace] = []
    for r in rows(
        con,
        f"SELECT * FROM read_parquet({sql_str(parquet.as_posix())}) ORDER BY city_code, city_rank, place_id",
    ):
        signals = r["signals"] or {}
        place = accept(
            BundlePlace,
            {
                "id": r["place_id"],
                "golden_id": r["golden_id"],
                "city_code": r["city_code"],
                "name": r["name"],
                "name_local": r["name_local"],
                "name_en": r["name_en"],
                "category": r["category"],
                "tag": r["tag"],
                "lat": round(r["lat"], 7),
                "lon": round(r["lon"], 7),
                "address": r["address"],
                "website": r["website"],
                "phone": r["phone"],
                "opening_hours": r["opening_hours"],
                "wikidata_qid": r["wikidata_qid"],
                "description": r["description"],
                "score": r["score"],
                "rank": r["city_rank"],
                "n_sources": r["n_sources"],
                "confidence": signals.get("confidence"),
                "wikidata_sitelinks": signals.get("wikidata_sitelinks"),
                "wikivoyage_listed": signals.get("wikivoyage_listed"),
                "sources": [
                    {
                        "source": s["source"],
                        "source_id": s["source_id"],
                        "licence": s["licence"],
                        "fetched_at": utc_timestamp(s["fetched_at"]),
                        "raw_ref": s["raw_ref"],
                    }
                    for s in r["sources"]
                ],
            },
            file=PLACES_FILE,
            row=str(r["place_id"]),
            rejected=rejected,
        )
        if place is not None:
            out.append(place)
    con.close()
    return out


def read_places(path: Path) -> list[BundlePlace]:
    return read_jsonl_gz(path, BundlePlace)


def attach_covers(places: list[BundlePlace], covers: CoversFile) -> list[BundlePlace]:
    """Each place with the cover of its Wikidata item, when the covers step found one."""
    return [
        p.model_copy(update={"cover": covers.places.get(p.wikidata_qid)}) if p.wikidata_qid else p
        for p in places
    ]


def read_city_covers(path: Path) -> list[BundleCityCover]:
    return [BundleCityCover.model_validate(c) for c in read_json(path)]


def covers_check(places: list[BundlePlace], city_covers: list[BundleCityCover]) -> CheckResult:
    with_qid = sum(1 for p in places if p.wikidata_qid)
    with_cover = sum(1 for p in places if p.cover)
    return CheckResult(
        "covers.coverage",
        "info",
        f"{with_cover:,} of {len(places):,} places ({with_qid:,} with a Wikidata item) and "
        f"{len(city_covers)} cities have a cover photo",
    )


def source_infos(
    registry: Registry, places: list[BundlePlace], out: Path, date: str
) -> list[BundleSourceInfo]:
    """Every enabled registry source (and any other that has places), with its counts and freshness."""
    per_source: Counter[str] = Counter()
    latest: dict[str, str] = {}
    for p in places:
        for s in {s.source for s in p.sources}:
            per_source[s] += 1
        for s in p.sources:
            latest[s.source] = max(latest.get(s.source, ""), s.fetched_at)
    keys = [k for k, e in registry.sources.items() if e.enabled or per_source[k]]
    infos = []
    for key in keys:
        entry = registry.sources[key]
        stats_path = stage_stats_file(out, date, key)
        stats = read_json(stats_path) if stats_path.is_file() else {}
        infos.append(
            BundleSourceInfo(
                id=key,
                name=entry.name,
                url=entry.url,
                licence=entry.licence,
                licence_detail=entry.licence_detail,
                licence_urls=entry.licence_urls,
                attribution=entry.attribution,
                terms_checked_on=entry.terms_checked_on.isoformat(),
                allowed_uses=entry.allowed_uses,
                enabled=entry.enabled,
                version=stats.get("version"),
                fetched_at=latest.get(key) or stats.get("fetched_at"),
                staged_rows=stats.get("staged_rows"),
                places=per_source[key],
            )
        )
    return infos


def previous_manifest(out: Path, date: str) -> dict[str, Any] | None:
    """The newest earlier bundle's manifest that passed its checks."""
    return latest_passed(
        ((d, bundle_dir(out, d) / MANIFEST_FILE) for d in dated_dirs(bundles_root(out))),
        date,
        passed=lambda manifest: bool(manifest.get("checks", {}).get("passed")),
    )


def build_bundle(
    out: Path,
    date: str,
    *,
    registry: Registry,
    config: CurationConfig | None = None,
    config_dir: Path = CONFIG_DIR,
    created_at: datetime | None = None,
    parquet: bool = True,
    stay: bool = True,
) -> tuple[Path, BundleManifest]:
    """Write bundles/<date>/ from curated/<date>/. The bundle is written even when a check fails (so it can
    be inspected), but then its manifest says `passed: false` and the load job skips it."""
    cfg = config or load_curation_config(config_dir)
    curated = curated_file(out, date)
    if not curated.is_file():
        raise FileNotFoundError(f"No curated places for {date} ({curated}); run curate first")
    curate_stats = read_json(curate_stats_file(out, date))
    rejected: list[Rejected] = []
    places = load_places(curated, rejected=rejected)

    upstream = None
    if checks_file(out, date).is_file():
        upstream = read_json(checks_file(out, date))

    enrichment = load_enrichment(out, date, [p.id for p in places], rejected=rejected)
    found_covers = find_covers(out, date)
    city_covers: list[BundleCityCover] = []
    covers_summary: BundleCoversSummary | None = None
    if found_covers is not None:
        covers = read_covers(found_covers[0])
        places = attach_covers(places, covers)
        city_covers = covers.cities
        covers_summary = BundleCoversSummary(
            places=sum(1 for p in places if p.cover), cities=len(city_covers), source_date=found_covers[1]
        )

    ctx = BundleCheckContext(
        registry=registry,
        cities={c.code: c for c in load_cities(config_dir=config_dir)},
        countries=load_countries(config_dir),
        taxonomy=load_taxonomy(config_dir),
        config=cfg,
        curate_stats=curate_stats,
        upstream_checks=upstream,
        previous=previous_manifest(out, date),
        enrichment=enrichment,
    )
    stay_data = (
        build_stay(out, date, registry=registry, config_dir=config_dir, rejected=rejected) if stay else None
    )
    checks = [*bundle_checks(places, ctx), named("contract", lambda: [contract_check(rejected)])]
    if stay_data:  # the stay rows were checked as they loaded (bundle_stay.check_stay_bundle)
        checks.append(named("stay", lambda: stay_data.results))
    if covers_summary is not None:
        checks.append(named("covers", lambda: [covers_check(places, city_covers)]))
    outcome = run_checks(checks, log=log)
    passed, results = outcome.passed, outcome.results

    target = bundle_dir(out, date)
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True)
    writer = BundleWriter(target)
    writer.jsonl(PLACES_FILE, places)
    if enrichment is not None:
        writer.jsonl(ENRICHMENT_FILE, enrichment.rows)
        if parquet:
            write_enrichment_parquet(writer.path(ENRICHMENT_PARQUET_FILE), enrichment)
            writer.record(ENRICHMENT_PARQUET_FILE, len(enrichment.rows))
    if city_covers:
        writer.json(CITY_COVERS_FILE, city_covers)
    writer.json(SOURCES_FILE, source_infos(registry, places, out, date))
    if parquet:
        writer.copy(PARQUET_FILE, curated, len(places))
    if stay_data:
        write_stay(out, date, writer, stay_data, parquet=parquet)

    by_source: Counter[str] = Counter()
    for p in places:
        for s in {s.source for s in p.sources}:
            by_source[s] += 1
    counts = BundleCounts(
        places=len(places),
        cities=len({p.city_code for p in places}),
        by_city=dict(sorted(Counter(p.city_code for p in places).items())),
        by_category=dict(sorted(Counter(p.category for p in places).items())),
        by_tag=dict(sorted(Counter(p.tag for p in places).items())),
        by_source=dict(sorted(by_source.items())),
        with_licence=sum(1 for p in places if not any(licence_missing(s.licence) for s in p.sources)),
        with_sources=sum(1 for p in places if p.sources),
    )
    manifest = BundleManifest(
        bundle_date=date,
        run_date=date,
        created_at=utc_timestamp(created_at or utc_now()),
        pipeline_version=__version__,
        input=curate_stats["input"],
        settings={
            "budget": cfg.budget.model_dump(),
            "min_confidence": cfg.min_confidence,
            "mix": cfg.mix.model_dump(),
        },
        files=writer.files,
        counts=counts,
        checks=BundleChecks(passed=passed, results=[BundleCheck(**asdict(r)) for r in results]),
        enrichment=summarise(enrichment) if enrichment is not None else None,
        stay=stay_data.section if stay_data else None,
        covers=covers_summary,
    )
    if enrichment is not None and (scores := eval_scores(out, models_by_use(enrichment))):
        manifest.evals["enrich"] = scores
    write_json(target / MANIFEST_FILE, manifest.model_dump(mode="json"))
    log.info("bundle %s: %s places, checks %s", target, f"{len(places):,}", "passed" if passed else "FAILED")
    return target, manifest


def verify_bundle(path: Path) -> BundleManifest:
    """Re-read a bundle folder and check each file's size and checksum against its manifest."""
    manifest = BundleManifest.model_validate(read_json(path / MANIFEST_FILE))
    for f in manifest.files:
        actual = sha256_file(path / f.name)
        if actual != f.sha256:
            raise ValueError(f"{f.name}: checksum {actual} does not match the manifest ({f.sha256})")
    return manifest


def bundle_report(manifest: BundleManifest) -> str:
    """The bundle's part of the Markdown run report."""
    c = manifest.counts
    source = "match output"
    lines = [
        "",
        f"## Bundle {manifest.bundle_date}",
        "",
        f"Checks: **{'passed' if manifest.checks.passed else 'FAILED'}**. {c.places:,} curated places "
        f"in {c.cities} cities (input: {source}). Graph budget {manifest.settings['budget']['total']:,}.",
        "",
        "| Colour tag | Places | Share |",
        "|---|---:|---:|",
    ]
    lines += [
        f"| {t} | {n:,} | {n / c.places:.1%} |" for t, n in sorted(c.by_tag.items(), key=lambda kv: -kv[1])
    ]
    if manifest.enrichment:
        e = manifest.enrichment
        lines += [
            "",
            f"Enrichment: {e.places:,} of {c.places:,} places ({e.with_summary:,} AI summaries) by "
            f"{', '.join(e.models)}, newest answer {e.enriched_at}.",
        ]
    if manifest.covers:
        cv = manifest.covers
        lines += [
            "",
            f"Covers: {cv.places:,} of {c.places:,} places and {cv.cities} cities have a cover photo "
            f"(covers/{cv.source_date}).",
        ]
    lines += ["", "| Source | Places citing it |", "|---|---:|"]
    lines += [f"| {s} | {n:,} |" for s, n in sorted(c.by_source.items())]
    lines += ["", "| Check | Status | Detail |", "|---|---|---|"]
    pipe = chr(92) + "|"
    lines += [
        f"| {r.name} | {r.status if r.status != 'fail' else '**FAIL**'} | {r.detail.replace('|', pipe)} |"
        for r in manifest.checks.results
        if not r.name.startswith("staging.") or r.status in ("fail", "warn")
    ]
    return "\n".join(lines) + "\n"


def append_bundle_report(out: Path, date: str, manifest: BundleManifest) -> None:
    """Add the bundle section to the run report and to the CI run summary ($GITHUB_STEP_SUMMARY)."""
    text = bundle_report(manifest)
    md = report_md(out, date)
    if md.is_file():
        with open(md, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
