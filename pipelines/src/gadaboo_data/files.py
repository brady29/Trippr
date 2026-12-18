"""Small file helpers every stage shares: a file's checksum, and gzipped JSON Lines."""

from __future__ import annotations

import gzip
import hashlib
from collections.abc import Iterable
from pathlib import Path

from pydantic import BaseModel


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_jsonl_gz(path: Path, items: Iterable[BaseModel]) -> int:
    """One model per line, gzipped; mtime 0 so the same rows always give the same bytes. Returns the rows."""
    n = 0
    with open(path, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0, filename="") as gz:
        for item in items:
            gz.write((item.model_dump_json() + "\n").encode("utf-8"))
            n += 1
    return n


def read_jsonl_gz[M: BaseModel](path: Path, model: type[M]) -> list[M]:
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return [model.model_validate_json(line) for line in fh if line.strip()]
