"""The enrichment part of a bundle (docs/data-platform-spec.md, Feature 3).

When the enrich stage has written `enriched/<date>/enrichment.parquet`, the bundle carries it next to the
places, keyed by the same id:

    enrichment.jsonl.gz   one enriched place per line (BundleEnrichment), in the order of places.jsonl.gz
    enrichment.parquet    the same rows for DuckDB and BigQuery

The places file itself is unchanged (so the embeddings, the golden places and the loader's place contract are
not touched); the load job joins the two files by id. A bundle without enrichment is still valid. The manifest
gets an `enrichment` section (counts, model, date) and `evals.enrich` (the model's eval scores, when
`eval-enrich` has been run for it). Read by the zod schemas in packages/contracts/src/catalogue.ts (held to these models by contract.py).
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from pydantic import Field

from .duck import connect, rows, run, sql_str
from .enrich.settings import enriched_file, eval_root
from .layout import dated_dirs, read_json
from .quality import CheckResult
from .settings import utc_timestamp
from .wire import Count, IsoDay, PlaceId, Rejected, UtcTimestamp, WireModel, accept

ENRICHMENT_FILE = "enrichment.jsonl.gz"
ENRICHMENT_PARQUET_FILE = "enrichment.parquet"

# The numbers from an eval report that the Data page shows (the rest stay in the report).
EVAL_METRICS = (
    "n",
    "valid_rate",
    "tag_f1",
    "duration_within_tolerance",
    "best_time_accuracy",
    "indoor_accuracy",
    "summary_rule_unsupported_rate",
    "summary_judge_unsupported_rate",
    "display_name_match",
)


class BundleEnrichmentProvenance(WireModel):
    """Where the AI-written fields came from. `summary_ai` is what the app's label hangs on."""

    summary_ai: bool
    model: str
    prompt_version: str
    enriched_at: UtcTimestamp
    batch_id: str | None
    input_sources: list[str]


class BundleEnrichment(WireModel):
    id: PlaceId
    # Taxonomy categories the model chose, at most four (enrich/schema.py).
    tags: list[str] = Field(max_length=4)
    # One line; empty when the model could not say anything the sources support.
    summary: str = Field(max_length=140)
    duration_min: int | None = Field(ge=5, le=1440)
    best_time: Literal["morning", "afternoon", "evening", "night", "any"] | None
    indoor: bool | None
    price_level: Literal["free", "$", "$$", "$$$"] | None
    good_for: list[Literal["rain", "families", "nightlife", "views"]]
    # Suggestions: the app shows display_name as a subtitle only, and only when is_generic_name is set.
    display_name: str | None
    is_generic_name: bool
    ai: bool
    ai_label: str | None
    provenance: BundleEnrichmentProvenance


class BundleEnrichmentSummary(WireModel):
    """The manifest's `enrichment` section."""

    places: Count
    with_summary: Count
    models: list[str]
    prompt_versions: list[str]
    # The newest enriched_at among the places, and the enriched/<date> folder the rows came from.
    enriched_at: UtcTimestamp | None
    source_date: IsoDay


@dataclass
class EnrichmentData:
    rows: list[BundleEnrichment]
    source_date: str
    source: Path
    dropped: int  # enriched places that are not in the bundle (curation moved on)


def find_enrichment(out: Path, date: str) -> tuple[Path, str] | None:
    """The enrichment for the bundle's date, else the newest one before it (enrichment is cached across
    runs, so a bundle built a day later still uses the last enriched answers)."""
    for d in [date, *reversed([d for d in dated_dirs(out / "enriched") if d < date])]:
        path = enriched_file(out, d)
        if path.is_file():
            return path, d
    return None


def load_enrichment(
    out: Path, date: str, place_ids: Iterable[str], *, rejected: list[Rejected] | None = None
) -> EnrichmentData | None:
    """The enrichment rows for the bundle's places, in the order of `place_ids`; None when there is none. A row
    that breaks the bundle format is left out and noted in `rejected` (raised when there is no list)."""
    found = find_enrichment(out, date)
    if found is None:
        return None
    path, source_date = found
    con = connect()
    by_id: dict[str, BundleEnrichment] = {}
    for r in rows(con, f"SELECT * FROM read_parquet({sql_str(path.as_posix())}) ORDER BY place_id"):
        p = r["provenance"]
        item = accept(
            BundleEnrichment,
            {
                "id": r["place_id"],
                "tags": list(r["tags"] or []),
                "summary": r["summary"] or "",
                "duration_min": r["duration_min"],
                "best_time": r["best_time"],
                "indoor": r["indoor"],
                "price_level": r["price_level"],
                "good_for": list(r["good_for"] or []),
                "display_name": r["display_name"],
                "is_generic_name": bool(r["is_generic_name"]),
                "ai": bool(r["ai"]),
                "ai_label": r["ai_label"],
                "provenance": {
                    "summary_ai": bool(p["summary_ai"]),
                    "model": p["model"],
                    "prompt_version": p["prompt_version"],
                    "enriched_at": utc_timestamp(p["enriched_at"]),
                    "batch_id": p["batch_id"],
                    "input_sources": list(p["input_sources"] or []),
                },
            },
            file=ENRICHMENT_FILE,
            row=str(r["place_id"]),
            rejected=rejected,
        )
        if item is not None:
            by_id[item.id] = item
    con.close()
    ordered = [e for pid in place_ids if (e := by_id.get(pid)) is not None]
    return EnrichmentData(ordered, source_date, path, dropped=len(by_id) - len(ordered))


def write_enrichment_parquet(target: Path, data: EnrichmentData) -> None:
    """The enrich stage's Parquet, narrowed to the bundle's places."""
    con = connect()
    ids = ", ".join(sql_str(e.id) for e in data.rows) or "NULL"
    run(
        con,
        f"COPY (SELECT * FROM read_parquet({sql_str(data.source.as_posix())}) WHERE place_id IN ({ids}) "
        f"ORDER BY place_id) TO {sql_str(target.as_posix())} (FORMAT parquet, COMPRESSION zstd)",
    )
    con.close()


def summarise(data: EnrichmentData) -> BundleEnrichmentSummary:
    stamps = [e.provenance.enriched_at for e in data.rows]
    return BundleEnrichmentSummary(
        places=len(data.rows),
        with_summary=sum(1 for e in data.rows if e.summary),
        models=sorted({e.provenance.model for e in data.rows}),
        prompt_versions=sorted({e.provenance.prompt_version for e in data.rows}),
        enriched_at=max(stamps) if stamps else None,
        source_date=data.source_date,
    )


def eval_scores(out: Path, models: list[str]) -> dict[str, Any] | None:
    """The newest-model eval report (out/enrich-eval/<model>/report.json) for the model that enriched the
    most places; None when `eval-enrich` has not been run for it."""
    for model in models:
        report = eval_root(out, model) / "report.json"
        if not report.is_file():
            continue
        data = read_json(report)
        metrics = data.get("metrics", {})
        return {
            "model": data.get("model", model),
            "judge_model": data.get("judge_model"),
            "metrics": {k: metrics[k] for k in EVAL_METRICS if k in metrics},
            "targets": data.get("targets", {}),
        }
    return None


def models_by_use(data: EnrichmentData) -> list[str]:
    return [m for m, _ in Counter(e.provenance.model for e in data.rows).most_common()]


def check_enrichment(items: list[BundleEnrichment], n_places: int, dropped: int = 0) -> list[CheckResult]:
    """Every AI-written summary says so: the app's "Summary written by AI" label needs the provenance."""
    unlabelled = sorted(
        e.id
        for e in items
        if e.summary
        and not (
            e.ai
            and e.ai_label
            and e.provenance.summary_ai
            and e.provenance.model
            and e.provenance.prompt_version
            and e.provenance.enriched_at
        )
    )
    claimed = sorted(e.id for e in items if not e.summary and e.provenance.summary_ai)
    results = [
        CheckResult(
            "enrichment.summary_provenance",
            "fail",
            f"{len(unlabelled)} places have a summary without summary_ai provenance, an AI label, a model "
            f"or a date; {len(claimed)} claim an AI summary they do not have",
            {"examples": (unlabelled + claimed)[:5]},
        )
        if unlabelled or claimed
        else CheckResult(
            "enrichment.summary_provenance",
            "pass",
            f"all {sum(1 for e in items if e.summary):,} summaries carry summary_ai provenance and an AI label",
        )
    ]
    note = f"{len(items):,} of {n_places:,} places enriched"
    if dropped:
        note += f"; {dropped:,} enriched places are no longer in the bundle"
    results.append(CheckResult("enrichment.coverage", "info", note))
    return results
