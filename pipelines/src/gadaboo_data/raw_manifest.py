"""The manifest every extract writes beside its raw files: raw/<source>/<date>/_meta.json.

One model, one writer (`write_raw_manifest`) and one reader (`read_raw_manifest`), so the header (source,
licence, attribution, version, fetch time, row count) and the per-file entries mean the same thing in every
extractor and every stage that reads them.

The file's shape is what the extractors have always written, and manifests already on disk and in the bucket
must keep reading: every field is optional on read, fields this model does not name are kept as they are
(each source adds its own: `snapshots` and `coverage` for Inside Airbnb, `fetched_tags` for OpenStreetMap,
`dump_date` for Wikivoyage), and a manifest read and written again keeps its keys, their order and its nulls.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, PrivateAttr, model_validator

from .layout import raw_meta_file, read_json, write_json
from .registry import SourceEntry


class _AsWritten(BaseModel):
    """A JSON object that goes back out the way it came in: unknown keys kept, absent keys not invented,
    keys in their original order."""

    model_config = ConfigDict(extra="allow")

    _order: tuple[str, ...] = PrivateAttr(default=())

    @model_validator(mode="wrap")
    @classmethod
    def _remember_order(cls, value: Any, handler: Any) -> Any:
        obj = handler(value)
        if isinstance(value, dict):
            obj._order = tuple(value)
        return obj

    def to_wire(self) -> dict[str, Any]:
        data = self.model_dump(exclude_unset=True)
        return {k: data[k] for k in self._order if k in data} | data


class RawFile(_AsWritten):
    """One raw file's entry. Sources add their own facts (bbox, seconds, url, osm_base, ...)."""

    city: str | None = None
    rows: int | None = None
    bytes: int | None = None
    sha256: str | None = None
    fetched_at: str | None = None
    name: str | None = None  # Inside Airbnb: the file's name within its snapshot
    snapshot: str | None = None  # Inside Airbnb: the snapshot date the file is from


class RawManifest(_AsWritten):
    source: str | None = None
    source_name: str | None = None
    licence: str | None = None
    attribution: str | None = None
    terms_checked_on: str | None = None
    version: str | None = None
    dataset_path: str | None = None
    query_template: str | None = None
    run_date: str | None = None
    fetched_at: str | None = None
    row_count: int | None = None
    snapshots: dict[str, str] = {}  # Inside Airbnb: city code -> snapshot date
    files: dict[str, RawFile] = {}

    def to_wire(self) -> dict[str, Any]:
        data = super().to_wire()
        if "files" in data:
            data["files"] = {name: f.to_wire() for name, f in self.files.items()}
        return data

    def cities(self) -> list[str]:
        """The city codes the files cover."""
        return sorted({f.city for f in self.files.values() if f.city})


def read_manifest_file(path: Path) -> RawManifest:
    return RawManifest.model_validate(read_json(path))


def read_raw_manifest(out: Path, source: str, date: str) -> RawManifest:
    return read_manifest_file(raw_meta_file(out, source, date))


def existing_files(path: Path) -> dict[str, dict[str, Any]]:
    """The file entries of the manifest at `path` as written, or {} when there is none: what an extractor
    that runs city by city merges its new files into."""
    return read_manifest_file(path).to_wire().get("files", {}) if path.is_file() else {}


def write_raw_manifest(
    path: Path,
    *,
    source: str,
    entry: SourceEntry,
    version: str | None,
    dataset_path: str,
    query_template: str,
    run_date: str,
    files: dict[str, dict[str, Any]],
    fetched_at: str | None = None,
    row_count: int | None = None,
    extra: dict[str, Any] | None = None,
) -> RawManifest:
    """Write the manifest: the header every source shares (the licence and attribution come from the
    registry entry), then the source's own `extra` facts, then `files` sorted by name. `fetched_at` defaults
    to the newest file's and `row_count` to the sum of the files' rows."""
    manifest = RawManifest.model_validate(
        {
            "source": source,
            "source_name": entry.name,
            "licence": entry.licence,
            "attribution": entry.attribution.strip(),
            "terms_checked_on": entry.terms_checked_on.isoformat(),
            "version": version,
            "dataset_path": dataset_path,
            "query_template": query_template,
            "run_date": run_date,
            "fetched_at": fetched_at or max(f["fetched_at"] for f in files.values()),
            "row_count": row_count if row_count is not None else sum(f["rows"] for f in files.values()),
            **(extra or {}),
            "files": dict(sorted(files.items())),
        }
    )
    write_json(path, manifest.to_wire())
    return manifest
