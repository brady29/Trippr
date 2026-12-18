"""What the bundle's models share: the value types of its wire format, how an absent section is written, how a
row that breaks the format is kept out, and the writer that records each file as it writes it.

The format is defined once, by the pydantic models built from these types (bundle.py, bundle_stay.py,
bundle_enrichment.py, covers.py). contract.py exports them as JSON Schema, and a test in packages/contracts
holds the API's zod schemas to that file, so the reader cannot refuse what the writer's own models accept.
"""

from __future__ import annotations

import shutil
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from .files import sha256_file, write_jsonl_gz
from .layout import write_json
from .quality import CheckResult

# --- value types ----------------------------------------------------------------------------------------


def utf16_len(text: str) -> int:
    """The length of `text` as JavaScript counts it (UTF-16 code units): a character outside the Basic
    Multilingual Plane, such as most emoji, counts twice."""
    return len(text.encode("utf-16-le")) // 2


def utf16_max(limit: int) -> AfterValidator:
    """At most `limit` UTF-16 code units, the unit zod's `.max()` counts.

    Pair it with `max_length=limit`: JSON Schema can only say "at most `limit` characters", so that is what the
    contract exports and what the zod schema is compared with, while this validator applies the count zod
    actually uses. A string within it is always within `max_length` too (a code point is one or two units).
    """

    def check(value: str) -> str:
        if (n := utf16_len(value)) > limit:
            raise ValueError(f"{n} UTF-16 code units; at most {limit} (the reader counts as JavaScript does)")
        return value

    return AfterValidator(check)


#: "2026-11-22T18:13:26Z": every timestamp in a bundle (settings.utc_timestamp writes it).
UtcTimestamp = Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")]
#: "2026-11-22".
IsoDay = Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}$")]
#: A Gadaboo city, "TYO".
CityCode = Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]
#: A catalogue place: "cat-" plus 16 hex characters (curation.py). It becomes the Activity id.
PlaceId = Annotated[str, StringConstraints(pattern=r"^cat-[0-9a-z]{1,32}$")]
#: A Wikidata item, "Q1490".
Qid = Annotated[str, StringConstraints(pattern=r"^Q[1-9]\d*$")]
Sha256Hex = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
NonEmpty = Annotated[str, StringConstraints(min_length=1)]
#: A name as the app shows it.
Name = Annotated[str, StringConstraints(min_length=1, max_length=300), utf16_max(300)]
Count = Annotated[int, Field(ge=0)]
Latitude = Annotated[float, Field(ge=-90, le=90)]
Longitude = Annotated[float, Field(ge=-180, le=180)]
#: A share or a confidence, 0 to 1.
Unit = Annotated[float, Field(ge=0, le=1)]
CheckStatus = Literal["pass", "fail", "warn", "info"]


class WireModel(BaseModel):
    """A JSON object of the bundle: unknown fields are refused, and a field with a default is always written."""

    model_config = ConfigDict(extra="forbid", json_schema_serialization_defaults_required=True)


def absent_when_none() -> Any:
    """The default of an optional part of the bundle (a manifest section, a place's cover). The one
    convention for "absent": the key is left out, never written as null."""
    return Field(default=None, exclude_if=lambda value: value is None)


# --- rows that break the format ---------------------------------------------------------------------------


@dataclass
class Rejected:
    file: str
    row: str
    error: str


def accept[M: BaseModel](
    model: type[M], values: dict[str, Any], *, file: str, row: str, rejected: list[Rejected] | None
) -> M | None:
    """`values` as a row of `file`, or None (noted in `rejected`) when they break the format: the row is left
    out of the bundle and `contract_check` fails it. Without a `rejected` list the error is raised."""
    try:
        return model.model_validate(values)
    except ValidationError as err:
        if rejected is None:
            raise
        first = err.errors()[0]
        where = ".".join(str(part) for part in first["loc"])
        rejected.append(Rejected(file, row, f"{where}: {first['msg']}"))
        return None


def contract_check(rejected: list[Rejected]) -> CheckResult:
    """Every row satisfies the bundle's format, so the load job can parse whatever a passed bundle holds."""
    if not rejected:
        return CheckResult("contract.rows", "pass", "every row satisfies the bundle format")
    files = sorted({r.file for r in rejected})
    return CheckResult(
        "contract.rows",
        "fail",
        f"{len(rejected):,} rows break the bundle format and were left out ({', '.join(files)})",
        {"examples": [f"{r.file} {r.row}: {r.error}" for r in rejected[:5]]},
    )


# --- writing ----------------------------------------------------------------------------------------------


class BundleFile(WireModel):
    """A file of the bundle as the manifest lists it."""

    name: str
    sha256: Sha256Hex
    bytes: Count
    rows: int | None = None


class BundleWriter:
    """Writes a bundle's files into `target` and lists each one, with its checksum and size, as it is written."""

    def __init__(self, target: Path) -> None:
        self.target = target
        self.files: list[BundleFile] = []

    def path(self, name: str) -> Path:
        return self.target / name

    def record(self, name: str, rows: int | None) -> BundleFile:
        """List a file that is already in the folder (one DuckDB wrote, say)."""
        path = self.path(name)
        entry = BundleFile(name=name, sha256=sha256_file(path), bytes=path.stat().st_size, rows=rows)
        self.files.append(entry)
        return entry

    def jsonl(self, name: str, items: Iterable[BaseModel]) -> BundleFile:
        """Gzipped JSON Lines, one model per line."""
        return self.record(name, write_jsonl_gz(self.path(name), items))

    def json(self, name: str, items: list[BaseModel]) -> BundleFile:
        """A JSON array of models."""
        write_json(self.path(name), [item.model_dump(mode="json") for item in items])
        return self.record(name, len(items))

    def copy(self, name: str, source: Path, rows: int | None) -> BundleFile:
        shutil.copyfile(source, self.path(name))
        return self.record(name, rows)
