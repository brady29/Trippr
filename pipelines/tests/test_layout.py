"""The run layout: where files live, the newest and the previous dated folder, and the upload list."""

from __future__ import annotations

import shutil
from pathlib import Path

from gadaboo_data import layout
from gadaboo_data.bundle_enrichment import find_enrichment
from gadaboo_data.covers import find_covers
from gadaboo_data.stay.airbnb import find_fx_rates
from gadaboo_data.storage import run_paths

from .conftest import FIXTURE_DATE, STAY_FIXTURES

D1, D2, D3 = "2026-01-05", "2026-02-05", "2026-03-05"


def touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{}", encoding="utf-8")
    return path


def test_every_dated_artefact_sits_under_its_folder_and_date(tmp_path):
    rel = {
        layout.raw_meta_file(tmp_path, "osm", D1): "raw/osm/2026-01-05/_meta.json",
        layout.fx_rates_file(tmp_path, D1): "raw/boc_fx/2026-01-05/rates.json",
        layout.staged_file(tmp_path, D1, "osm"): "staging/2026-01-05/osm.parquet",
        layout.wikidata_qids_file(tmp_path, D1): "staging/2026-01-05/aux/wikidata_qids.parquet",
        layout.stay_table(tmp_path, D1, "hotel"): "staging/2026-01-05/stay/hotel.parquet",
        layout.stay_table(tmp_path, D1, "stay_unit"): "curated/2026-01-05/stay/stay_unit.parquet",
        layout.golden_file(tmp_path, D1): "matched/2026-01-05/golden.parquet",
        layout.curated_file(tmp_path, D1): "curated/2026-01-05/curated_place.parquet",
        layout.covers_file(tmp_path, D1): "covers/2026-01-05/covers.json",
        layout.enriched_file(tmp_path, D1): "enriched/2026-01-05/enrichment.parquet",
        layout.bundle_places_file(tmp_path, D1): "bundles/2026-01-05/places.parquet",
        layout.embeddings_dir(tmp_path, D1): "embeddings/2026-01-05",
        layout.checks_file(tmp_path, D1): "reports/2026-01-05.checks.json",
        layout.stay_checks_file(tmp_path, D1): "reports/2026-01-05.stay.checks.json",
        layout.search_eval_file(tmp_path, D1): "reports/2026-01-05.search-eval.json",
        layout.enrich_eval_root(tmp_path, "m"): "enrich-eval/m",
        layout.embeddings_cache_file(tmp_path, "bge"): "cache/embeddings/bge.parquet",
    }
    assert {p.relative_to(tmp_path).as_posix() for p in rel} == set(rel.values())
    assert all(p.relative_to(tmp_path).as_posix() == expected for p, expected in rel.items())


def test_latest_and_previous_dated_folder(tmp_path):
    parent = tmp_path / "curated"
    assert layout.latest_dated(parent) is None and layout.previous_dated(parent, D2) is None  # no folder yet
    for d in (D1, D2, D3):
        (parent / d).mkdir(parents=True)
    (parent / "notes").mkdir()  # not a date: ignored
    touch(parent / "2026-04-05")  # a file, not a folder: ignored
    assert layout.dated_dirs(parent) == [D1, D2, D3]
    assert layout.latest_dated(parent) == D3
    assert layout.latest_dated(parent, upto=D2) == D2  # at or before
    assert layout.latest_dated(parent, upto="2026-02-04") == D1
    assert layout.latest_dated(parent, upto="2025-12-31") is None
    assert layout.previous_dated(parent, D2) == D1  # strictly before
    assert layout.previous_dated(parent, D1) is None


def test_latest_needs_the_file_that_marks_a_finished_folder(tmp_path):
    for d in (D1, D2, D3):
        layout.curated_dir(tmp_path, d).mkdir(parents=True)
    assert layout.latest_curated_date(tmp_path) is None  # folders, but curate has not finished in any
    touch(layout.curated_file(tmp_path, D1))
    touch(layout.curated_file(tmp_path, D2))
    assert layout.latest_curated_date(tmp_path) == D2
    assert layout.previous_dated(layout.curated_root(tmp_path), D3, layout.CURATED_PLACES) == D2
    assert layout.dates_with(layout.curated_root(tmp_path), layout.CURATED_PLACES) == [D1, D2]


def test_the_named_latest_helpers(tmp_path):
    touch(layout.raw_meta_file(tmp_path, "osm", D1))
    touch(layout.raw_dir(tmp_path, "overture", D2) / "TYO.parquet")  # an unfinished extract: no manifest
    assert layout.latest_raw_date(tmp_path) == D2
    assert layout.latest_extract_date(tmp_path, "osm") == D1
    assert layout.latest_extract_date(tmp_path, "overture") is None
    assert layout.raw_sources(tmp_path, D1) == ["osm"] and layout.raw_sources(tmp_path, D2) == []
    layout.staging_dir(tmp_path, D1).mkdir(parents=True)
    assert layout.latest_staging_date(tmp_path) == D1
    touch(layout.golden_file(tmp_path, D1))
    layout.matched_dir(tmp_path, D2).mkdir()
    assert layout.latest_matched_date(tmp_path) == D1
    touch(layout.bundle_places_file(tmp_path, D2))
    assert layout.latest_bundle_date(tmp_path) == D2
    layout.embeddings_dir(tmp_path, D3).mkdir(parents=True)
    assert layout.latest_embeddings_date(tmp_path) == D3
    touch(layout.stay_checks_file(tmp_path, D2))
    touch(layout.stay_checks_file(tmp_path, D1))
    touch(layout.checks_file(tmp_path, D3))  # the main checks are not stay checks
    assert [d for d, _ in layout.stay_checks_files(tmp_path)] == [D1, D2]


def test_enrichment_covers_and_rates_fall_back_to_the_newest_earlier_date(tmp_path):
    assert find_enrichment(tmp_path, D2) is None and find_covers(tmp_path, D2) is None
    touch(layout.enriched_file(tmp_path, D1))
    touch(layout.enriched_file(tmp_path, D3))
    touch(layout.covers_file(tmp_path, D1))
    assert find_enrichment(tmp_path, D2) == (layout.enriched_file(tmp_path, D1), D1)  # not the later one
    assert find_enrichment(tmp_path, D3) == (layout.enriched_file(tmp_path, D3), D3)
    assert find_covers(tmp_path, D3) == (layout.covers_file(tmp_path, D1), D1)
    rates = (STAY_FIXTURES / "raw/boc_fx" / FIXTURE_DATE / "rates.json").read_bytes()
    touch(layout.fx_rates_file(tmp_path, D1)).write_bytes(rates)
    layout.raw_dir(tmp_path, "boc_fx", D2).mkdir(parents=True)  # a folder without a response
    assert find_fx_rates(tmp_path, D3)[1] == D1


def make_run(out: Path, date: str) -> None:
    touch(layout.raw_meta_file(out, "overture", date))
    touch(layout.raw_dir(out, "osm", date) / "TYO.parquet")  # no manifest: not a finished extract
    touch(layout.staged_file(out, date, "overture"))
    touch(layout.golden_file(out, date))
    touch(layout.curated_file(out, date))
    touch(layout.bundle_places_file(out, date))
    touch(layout.covers_file(out, date))
    touch(layout.enriched_file(out, date))
    touch(layout.embeddings_dir(out, date) / "manifest.json")
    for report in (layout.report_md, layout.report_json, layout.checks_file):
        touch(report(out, date))
    touch(layout.stay_report_md(out, date))
    touch(layout.stay_checks_file(out, date))


def test_the_upload_list_comes_from_the_layout(tmp_path):
    make_run(tmp_path, D1)
    make_run(tmp_path, D2)
    uploaded = [p.relative_to(tmp_path).as_posix() for p in run_paths(tmp_path, D2)]
    assert uploaded == [
        "raw/overture/2026-02-05",
        "staging/2026-02-05",
        "matched/2026-02-05",
        "curated/2026-02-05",
        "covers/2026-02-05",
        "enriched/2026-02-05",
        "bundles/2026-02-05",
        "reports/2026-02-05.md",
        "reports/2026-02-05.json",
        "reports/2026-02-05.checks.json",
        "reports/2026-02-05.stay.md",
        "reports/2026-02-05.stay.checks.json",
    ]
    touch(layout.latest_json(tmp_path))  # written only by a passed run
    assert run_paths(tmp_path, D2)[-1] == layout.latest_json(tmp_path)
    assert run_paths(tmp_path, D3) == [layout.latest_json(tmp_path)]  # nothing ran on that date


def test_the_enrichment_covers_and_checks_are_uploaded_only_when_the_run_made_them(tmp_path):
    make_run(tmp_path, D1)
    made = {p.relative_to(tmp_path).as_posix() for p in run_paths(tmp_path, D1)}
    assert {"enriched/2026-01-05", "covers/2026-01-05", "reports/2026-01-05.checks.json"} <= made
    assert "embeddings/2026-01-05" not in made

    # A run without enrichment, covers or a checks file (the stages are optional) uploads the rest.
    shutil.rmtree(layout.enriched_file(tmp_path, D1).parent)
    shutil.rmtree(layout.covers_file(tmp_path, D1).parent)
    layout.checks_file(tmp_path, D1).unlink()
    left = {p.relative_to(tmp_path).as_posix() for p in run_paths(tmp_path, D1)}
    assert left == made - {"enriched/2026-01-05", "covers/2026-01-05", "reports/2026-01-05.checks.json"}
    assert all(p.exists() for p in run_paths(tmp_path, D1))


def test_what_is_not_uploaded_is_listed_with_its_reason(tmp_path):
    left_out = {
        a.path.relative_to(tmp_path).as_posix(): a.note
        for a in layout.run_artefacts(tmp_path, D1)
        if not a.uploaded
    }
    assert set(left_out) == {"embeddings/2026-01-05"}
    assert left_out["embeddings/2026-01-05"].startswith("deliberate")
    # Every dated folder and report a run leaves on disk is in the list, uploaded or not, so a new one
    # cannot be forgotten without this test saying so.
    make_run(tmp_path, D1)
    listed = {a.path for a in layout.run_artefacts(tmp_path, D1)}
    on_disk = set(tmp_path.glob(f"*/{D1}")) | set(layout.reports_dir(tmp_path).glob(f"{D1}*"))
    assert len(on_disk) >= 12 and on_disk <= listed
