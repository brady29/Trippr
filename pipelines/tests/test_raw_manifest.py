"""raw/<source>/<date>/_meta.json: one model, one writer, and old files still read."""

from __future__ import annotations

import json

from gadaboo_data.layout import raw_meta_file, read_json, write_json
from gadaboo_data.raw_manifest import (
    RawManifest,
    existing_files,
    read_manifest_file,
    read_raw_manifest,
    write_raw_manifest,
)

from .conftest import FIXTURE_DATA, FIXTURE_DATE, STAY_FIXTURES

FILE = {
    "city": "TYO",
    "country": "JP",
    "bbox": [139.0, 35.0, 140.0, 36.0],
    "rows": 3,
    "bytes": 10,
    "sha256": "ab" * 32,
    "fetched_at": "2026-11-18T06:00:00+00:00",
    "seconds": None,
}


def test_the_writer_gives_every_source_the_same_header(tmp_path, registry):
    path = raw_meta_file(tmp_path, "overture", "2026-11-18")
    entry = registry.require("overture")
    later = FILE | {"city": "OSA", "rows": 4, "fetched_at": "2026-11-18T07:00:00+00:00"}
    manifest = write_raw_manifest(
        path,
        source="overture",
        entry=entry,
        version="2026-11-01.0",
        dataset_path="s3://bucket/places",
        query_template="SELECT ...",
        run_date="2026-11-18",
        files={"TYO.parquet": FILE, "OSA.parquet": later},
        extra={"release_catalog": "https://example.test/catalog"},
    )
    written = read_json(path)
    assert list(written) == [
        "source",
        "source_name",
        "licence",
        "attribution",
        "terms_checked_on",
        "version",
        "dataset_path",
        "query_template",
        "run_date",
        "fetched_at",
        "row_count",
        "release_catalog",  # the source's own facts sit between the header and the files
        "files",
    ]
    assert written["licence"] == entry.licence and written["attribution"] == entry.attribution.strip()
    assert written["terms_checked_on"] == entry.terms_checked_on.isoformat()
    assert written["row_count"] == 7 and written["fetched_at"] == "2026-11-18T07:00:00+00:00"
    assert list(written["files"]) == ["OSA.parquet", "TYO.parquet"]  # sorted by name
    assert written["files"]["TYO.parquet"] == FILE and list(written["files"]["TYO.parquet"]) == list(FILE)
    assert manifest.to_wire() == written
    back = read_raw_manifest(tmp_path, "overture", "2026-11-18")
    assert back.version == "2026-11-01.0" and back.cities() == ["OSA", "TYO"]
    assert back.files["OSA.parquet"].rows == 4 and back.files["OSA.parquet"].sha256 == "ab" * 32
    assert back.files["TYO.parquet"].model_extra["bbox"] == [139.0, 35.0, 140.0, 36.0]
    assert existing_files(path) == written["files"]
    assert existing_files(tmp_path / "missing.json") == {}


def test_manifests_already_on_disk_read_and_write_back_unchanged(tmp_path):
    committed = sorted(FIXTURE_DATA.glob(f"raw/*/{FIXTURE_DATE}/_meta.json")) + sorted(
        STAY_FIXTURES.glob(f"raw/*/{FIXTURE_DATE}/_meta.json")
    )
    assert len(committed) >= 9
    for path in committed:
        manifest = read_manifest_file(path)
        assert manifest.source == path.parent.parent.name and manifest.files
        copy = tmp_path / "copy.json"
        write_json(copy, manifest.to_wire())
        # Same keys in the same order, same nulls, nothing invented: the bytes are the same.
        assert json.loads(copy.read_text("utf-8")) == json.loads(path.read_text("utf-8"))
        assert copy.read_text("utf-8").split() == path.read_text("utf-8").split(), path


def test_an_old_style_manifest_without_the_newer_fields_still_reads(tmp_path):
    old = {
        "source": "overture",
        "version": "2025-01-22.0",
        "note": "written before licences were recorded",
        "files": {"TYO.parquet": {"city": "TYO", "rows": 12}},  # no checksum, size or fetch time
    }
    path = raw_meta_file(tmp_path, "overture", "2025-02-01")
    write_json(path, old)
    manifest = read_raw_manifest(tmp_path, "overture", "2025-02-01")
    assert manifest.licence is None and manifest.attribution is None and manifest.fetched_at is None
    assert manifest.snapshots == {} and manifest.row_count is None
    entry = manifest.files["TYO.parquet"]
    assert (entry.city, entry.rows, entry.sha256, entry.fetched_at) == ("TYO", 12, None, None)
    assert manifest.to_wire() == old and list(manifest.to_wire()) == list(
        old
    )  # no nulls added on the way out
    write_json(path, {})  # the emptiest manifest there is
    empty = read_raw_manifest(tmp_path, "overture", "2025-02-01")
    assert empty.files == {} and empty.cities() == [] and empty.to_wire() == {}


def test_source_specific_fields_are_typed_where_the_stages_read_them():
    airbnb = read_manifest_file(STAY_FIXTURES / "raw/insideairbnb" / FIXTURE_DATE / "_meta.json")
    assert airbnb.snapshots and set(airbnb.snapshots) == set(airbnb.cities())
    assert all(f.snapshot and f.sha256 for f in airbnb.files.values())
    assert isinstance(RawManifest.model_validate({"snapshots": {"TYO": "2026-09-25"}}).snapshots, dict)
