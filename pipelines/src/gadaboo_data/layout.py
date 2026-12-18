"""Where every file of a run lives, which dated folder is the newest, and what a run uploads.

The local out/ directory mirrors the bucket layout. This is the only module that spells a folder or file
name of the layout: the stages ask it for a path, for "the newest dated folder that has X at or before D"
(`latest_dated`) and for the one before a date (`previous_dated`). `run_artefacts` lists what a run
wrote and which of it is uploaded, so the upload list (storage.py) cannot drift from the layout.

    raw/<source>/<date>/            what an extractor received, plus _meta.json (raw_manifest.py)
    staging/<date>/                 <source>.parquet, <source>.stats.json, aux/, stay/
    matched/<date>/                 links, golden, match stats, eval
    curated/<date>/                 curated_place.parquet, curate.stats.json, stay/
    covers/<date>/covers.json       cover photos
    enriched/<date>/                enrichment.parquet
    bundles/<date>/                 the bundle the load job reads
    embeddings/<date>/              place vectors
    reports/                        <date>.md, .json, .checks.json, .stay.md, .stay.checks.json, latest.json
    enrich/, enrich-eval/<model>/, cache/, downloads/, tmp/     working state that is not dated
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

RAW_META = "_meta.json"
GOLDEN = "golden.parquet"
CURATED_PLACES = "curated_place.parquet"
BUNDLE_PLACES = "places.parquet"
ENRICHMENT = "enrichment.parquet"
COVERS = "covers.json"
FX_RATES = "rates.json"

# Stay tables: the staged ones sit in a stay/ folder under staging/<date>/ (the staged_place tooling only looks
# at the Parquet files directly in staging/<date>/); the analytics output goes to curated/<date>/stay/.
STAGED_TABLES = (
    "hotel",
    "hotel_source",
    "airbnb_listing",
    "airbnb_calendar",
    "airbnb_reviews_monthly",
    "airbnb_neighbourhood",
)
CURATED_TABLES = ("stay_unit",)


# --- dated folders: the newest, and the one before ----------------------------------------------------


def dated_dirs(parent: Path) -> list[str]:
    """The names of the YYYY-MM-DD folders directly under `parent`, oldest first."""
    if not parent.is_dir():
        return []
    return sorted(p.name for p in parent.iterdir() if p.is_dir() and DATE_RE.match(p.name))


def dates_with(parent: Path, has: str | None = None, *, upto: str | None = None) -> list[str]:
    """The dated folders under `parent`, oldest first: only those holding the file `has` (when given), and
    none after `upto` (when given)."""
    return [
        d
        for d in dated_dirs(parent)
        if (upto is None or d <= upto) and (has is None or (parent / d / has).is_file())
    ]


def latest_dated(parent: Path, has: str | None = None, *, upto: str | None = None) -> str | None:
    """The newest dated folder under `parent` (holding `has`, at or before `upto`), or None."""
    dates = dates_with(parent, has, upto=upto)
    return dates[-1] if dates else None


def previous_dated(parent: Path, date: str, has: str | None = None) -> str | None:
    """The newest dated folder under `parent` strictly before `date` (holding `has`), or None."""
    dates = [d for d in dates_with(parent, has, upto=date) if d < date]
    return dates[-1] if dates else None


# --- raw ----------------------------------------------------------------------------------------------


def raw_root(out: Path) -> Path:
    return out / "raw"


def raw_source_dir(out: Path, source: str) -> Path:
    return raw_root(out) / source


def raw_dir(out: Path, source: str, date: str) -> Path:
    return raw_source_dir(out, source) / date


def raw_meta_file(out: Path, source: str, date: str) -> Path:
    """The extract's manifest (raw_manifest.py)."""
    return raw_dir(out, source, date) / RAW_META


def fx_rates_file(out: Path, date: str) -> Path:
    """The Bank of Canada response stored by extract/boc_fx.py."""
    return raw_dir(out, "boc_fx", date) / FX_RATES


def latest_fx_date(out: Path, upto: str) -> str | None:
    return latest_dated(raw_source_dir(out, "boc_fx"), FX_RATES, upto=upto)


def raw_sources(out: Path, date: str) -> list[str]:
    """The sources with a finished extract (a _meta.json) for `date`."""
    root = raw_root(out)
    if not root.is_dir():
        return []
    return sorted(p.name for p in root.iterdir() if (p / date / RAW_META).is_file())


def latest_raw_date(out: Path) -> str | None:
    dates = {d for source_dir in raw_root(out).glob("*") for d in dated_dirs(source_dir)}
    return max(dates) if dates else None


def latest_extract_date(out: Path, source: str) -> str | None:
    """The newest date `source` has a finished extract for."""
    return latest_dated(raw_source_dir(out, source), RAW_META)


def wikivoyage_downloads_dir(out: Path) -> Path:
    """Wikivoyage dumps, one folder per dump date (YYYYMMDD); kept across runs, never uploaded."""
    return out / "downloads" / "wikivoyage"


# --- staging ------------------------------------------------------------------------------------------


def staging_root(out: Path) -> Path:
    return out / "staging"


def staging_dir(out: Path, date: str) -> Path:
    return staging_root(out) / date


def staged_file(out: Path, date: str, source: str) -> Path:
    return staging_dir(out, date) / f"{source}.parquet"


def stage_stats_file(out: Path, date: str, source: str) -> Path:
    return staging_dir(out, date) / f"{source}.stats.json"


def wikidata_qids_file(out: Path, date: str) -> Path:
    """The Wikidata identifiers the stage step keeps beside the staged places for the match step."""
    return staging_dir(out, date) / "aux" / "wikidata_qids.parquet"


def staged_sources(out: Path, date: str) -> list[str]:
    return sorted(p.stem for p in staging_dir(out, date).glob("*.parquet"))


def latest_staging_date(out: Path) -> str | None:
    return latest_dated(staging_root(out))


def duckdb_temp_dir(out: Path) -> Path:
    """Where DuckDB spills to disk during matching."""
    return out / "tmp" / "duckdb"


# --- matched ------------------------------------------------------------------------------------------


def matched_root(out: Path) -> Path:
    return out / "matched"


def matched_dir(out: Path, date: str) -> Path:
    return matched_root(out) / date


def links_file(out: Path, date: str) -> Path:
    return matched_dir(out, date) / "links.parquet"


def golden_file(out: Path, date: str) -> Path:
    return matched_dir(out, date) / GOLDEN


def match_stats_file(out: Path, date: str) -> Path:
    return matched_dir(out, date) / "match.stats.json"


def eval_file(out: Path, date: str) -> Path:
    return matched_dir(out, date) / "eval.json"


def latest_matched_date(out: Path) -> str | None:
    return latest_dated(matched_root(out), GOLDEN)


# --- curated, covers, enrichment ----------------------------------------------------------------------


def curated_root(out: Path) -> Path:
    return out / "curated"


def curated_dir(out: Path, date: str) -> Path:
    return curated_root(out) / date


def curated_file(out: Path, date: str) -> Path:
    return curated_dir(out, date) / CURATED_PLACES


def curate_stats_file(out: Path, date: str) -> Path:
    return curated_dir(out, date) / "curate.stats.json"


def latest_curated_date(out: Path) -> str | None:
    return latest_dated(curated_root(out), CURATED_PLACES)


def covers_root(out: Path) -> Path:
    return out / "covers"


def covers_file(out: Path, date: str) -> Path:
    """The covers step's answers (covers.py)."""
    return covers_root(out) / date / COVERS


def latest_covers_date(out: Path, upto: str | None = None) -> str | None:
    return latest_dated(covers_root(out), COVERS, upto=upto)


def enrich_root(out: Path) -> Path:
    """State and cache of the production enrichment (cached across dates; not a dated folder)."""
    return out / "enrich"


def enrich_eval_root(out: Path, model: str) -> Path:
    """State and cache of enrichment eval runs, kept apart from production, one folder per model."""
    return out / "enrich-eval" / model


def enriched_root(out: Path) -> Path:
    return out / "enriched"


def enriched_file(out: Path, date: str) -> Path:
    """The enrich stage's output."""
    return enriched_root(out) / date / ENRICHMENT


def latest_enriched_date(out: Path, upto: str | None = None) -> str | None:
    return latest_dated(enriched_root(out), ENRICHMENT, upto=upto)


# --- stay ---------------------------------------------------------------------------------------------


def stay_staging_dir(out: Path, date: str) -> Path:
    return staging_dir(out, date) / "stay"


def curated_stay_dir(out: Path, date: str) -> Path:
    return curated_dir(out, date) / "stay"


def stay_table(out: Path, date: str, name: str) -> Path:
    base = stay_staging_dir(out, date) if name in STAGED_TABLES else curated_stay_dir(out, date)
    return base / f"{name}.parquet"


def stay_stats_file(out: Path, date: str, name: str) -> Path:
    return stay_staging_dir(out, date) / f"{name}.stats.json"


def stay_summary_file(out: Path, date: str) -> Path:
    return curated_stay_dir(out, date) / "stay_summary.json"


# --- bundles and embeddings ---------------------------------------------------------------------------


def bundles_root(out: Path) -> Path:
    return out / "bundles"


def bundle_dir(out: Path, date: str) -> Path:
    return bundles_root(out) / date


def bundle_places_file(out: Path, date: str) -> Path:
    return bundle_dir(out, date) / BUNDLE_PLACES


def latest_bundle_date(out: Path) -> str | None:
    return latest_dated(bundles_root(out), BUNDLE_PLACES)


def embeddings_root(out: Path) -> Path:
    return out / "embeddings"


def embeddings_dir(out: Path, date: str) -> Path:
    return embeddings_root(out) / date


def latest_embeddings_date(out: Path) -> str | None:
    return latest_dated(embeddings_root(out))


def embeddings_cache_file(out: Path, slug: str) -> Path:
    """One embedder's content-hash cache, kept across runs."""
    return out / "cache" / "embeddings" / f"{slug}.parquet"


# --- reports ------------------------------------------------------------------------------------------


def reports_dir(out: Path) -> Path:
    return out / "reports"


def checks_file(out: Path, date: str) -> Path:
    return reports_dir(out) / f"{date}.checks.json"


def report_md(out: Path, date: str) -> Path:
    return reports_dir(out) / f"{date}.md"


def report_json(out: Path, date: str) -> Path:
    return reports_dir(out) / f"{date}.json"


def latest_json(out: Path) -> Path:
    return reports_dir(out) / "latest.json"


def stay_checks_file(out: Path, date: str) -> Path:
    return reports_dir(out) / f"{date}.stay.checks.json"


def stay_checks_files(out: Path) -> list[tuple[str, Path]]:
    """(date, file) of every stay checks file, oldest first."""
    suffix = ".stay.checks.json"
    found = ((p.name[: -len(suffix)], p) for p in reports_dir(out).glob(f"*{suffix}"))
    return sorted((d, p) for d, p in found if DATE_RE.match(d))


def stay_report_md(out: Path, date: str) -> Path:
    return reports_dir(out) / f"{date}.stay.md"


def search_eval_file(out: Path, date: str) -> Path:
    return reports_dir(out) / f"{date}.search-eval.json"


# --- what a run wrote, and what of it is uploaded -----------------------------------------------------


@dataclass(frozen=True)
class Artefact:
    """One folder or file of a run. `uploaded` says whether `upload` copies it to the bucket; `note` is the
    reason when it does not."""

    path: Path
    uploaded: bool = True
    note: str = ""


def run_artefacts(out: Path, date: str) -> list[Artefact]:
    """Every dated folder and report of the run for `date`, in upload order, whether it exists or not.

    This is the one place that says what is left out of the upload. The working state that is not dated
    (enrich/, enrich-eval/, cache/, downloads/, tmp/) belongs to no run and is never uploaded."""
    return [
        *(Artefact(raw_dir(out, s, date)) for s in raw_sources(out, date)),
        Artefact(staging_dir(out, date)),
        Artefact(matched_dir(out, date)),
        Artefact(curated_dir(out, date)),
        Artefact(bundle_dir(out, date)),
        Artefact(report_md(out, date)),
        Artefact(report_json(out, date)),
        Artefact(stay_report_md(out, date)),
        Artefact(stay_checks_file(out, date)),
        # Only on a passed run (report.py writes it then): it is the next run's baseline.
        Artefact(latest_json(out)),
        Artefact(
            checks_file(out, date),
            uploaded=False,
            note="not known to be deliberate: its results are also in reports/<date>.json, which is uploaded",
        ),
        Artefact(
            covers_file(out, date).parent,
            uploaded=False,
            note="not known to be deliberate: the bundle carries the covers it used (city_covers.json)",
        ),
        Artefact(
            enriched_file(out, date).parent,
            uploaded=False,
            note="not known to be deliberate: made on the owner's laptop; the bundle carries enrichment.parquet",
        ),
        Artefact(
            embeddings_dir(out, date),
            uploaded=False,
            note="deliberate: made on the owner's laptop and uploaded by hand (docs/data-platform.md, "
            "Semantic search)",
        ),
    ]


def upload_paths(out: Path, date: str) -> list[Path]:
    """The existing folders and files `upload` copies for the run."""
    return [a.path for a in run_artefacts(out, date) if a.uploaded and a.path.exists()]


def read_json(path: Path) -> Any:
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2, sort_keys=False, default=str)
        fh.write("\n")
    tmp.replace(path)
