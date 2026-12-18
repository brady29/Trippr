"""The embed stage: curated places in, a Parquet of vectors and a manifest out.

    out/embeddings/<date>/embeddings.parquet   place_id, content_hash, vector
    out/embeddings/<date>/embeddings.f32       the same matrix, raw little-endian float32 (for the Node load job)
    out/embeddings/<date>/ids.json             place ids and content hashes, in the matrix's row order
    out/embeddings/<date>/manifest.json        model, version, dims, text version, counts, checksums
    out/cache/embeddings/<model>.parquet       content_hash -> vector, kept between runs

A vector is keyed by the hash of the model fingerprint and the exact text, so a place whose text did
not change is never embedded again (the same idea as the enrich stage's cache), and switching model or
template recomputes everything. The cache keeps every vector it has seen (a run limited to one city
must not forget the others); delete the file to start clean.
"""

from __future__ import annotations

import hashlib
import logging
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from ..files import sha256_file
from ..layout import read_json, write_json
from ..settings import utc_now
from ..wire import Count, NonEmpty, Sha256Hex
from .embedders import Embedder, fingerprint
from .inputs import PlaceRow, read_places
from .text import TEXT_VERSION, build_texts
from .vectors import IDS_FILE, MATRIX_FILE, read_vectors, write_sidecar, write_vectors

log = logging.getLogger(__name__)

DEFAULT_BATCH_SIZE = 64
VECTORS_FILE = "embeddings.parquet"
MANIFEST_FILE = "manifest.json"


class EmbeddingsManifest(BaseModel):
    """What the API's load job reads of an embed run's manifest.json (embeddingsManifestSchema in
    packages/contracts/src/search.ts). The run writes more (timings, cache counts); those are not part of the
    contract, and the reader keeps unknown fields."""

    model_config = ConfigDict(extra="allow", json_schema_serialization_defaults_required=True)

    stage: Literal["embed"]
    model: NonEmpty
    version: str
    dims: int = Field(ge=1, le=4096)
    normalized: Literal[True]
    similarity: Literal["cosine"]
    text_version: str
    count: Count
    created_at: str
    vectors_file: str
    vectors_sha256: Sha256Hex
    matrix_file: NonEmpty
    matrix_sha256: Sha256Hex
    ids_file: NonEmpty
    ids_sha256: Sha256Hex


def embeddings_dir(out: Path, date: str) -> Path:
    return out / "embeddings" / date


def latest_embeddings_date(out: Path) -> str | None:
    from ..layout import dated_dirs

    dates = dated_dirs(out / "embeddings")
    return dates[-1] if dates else None


def cache_file(out: Path, embedder: Embedder) -> Path:
    slug = re.sub(r"[^A-Za-z0-9._-]+", "_", embedder.name)
    return out / "cache" / "embeddings" / f"{slug}.parquet"


def content_hash(embedder: Embedder, text: str) -> str:
    """sha256 of what a vector depends on: the model fingerprint, the text version and the text."""
    payload = f"{fingerprint(embedder)}\n{TEXT_VERSION}\n{text}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


@dataclass
class EmbedResult:
    directory: Path
    manifest: dict[str, Any]

    @property
    def vectors_path(self) -> Path:
        return self.directory / VECTORS_FILE


def _load_cache(path: Path, dims: int) -> dict[str, np.ndarray]:
    if not path.is_file():
        return {}
    try:
        _, hashes, matrix = read_vectors(path)
    except Exception as err:  # a corrupt cache costs a recompute, never a failed run
        log.warning("ignoring unreadable embedding cache %s: %s", path, err)
        return {}
    if matrix.size == 0 or matrix.shape[1] != dims:
        return {}
    return dict(zip(hashes, matrix, strict=True))


def embed_places(
    places: list[PlaceRow],
    texts: list[str],
    embedder: Embedder,
    out: Path,
    date: str,
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
    use_cache: bool = True,
    input_label: str = "",
) -> EmbedResult:
    """Embed `texts` (one per place), reusing cached vectors, and write the run's files."""
    if len(places) != len(texts):
        raise ValueError("places and texts must have the same length")
    started = time.monotonic()
    hashes = [content_hash(embedder, t) for t in texts]
    cache_path = cache_file(out, embedder)
    cached = _load_cache(cache_path, embedder.dims) if use_cache else {}

    # Embed each distinct uncached text once, in batches.
    todo: dict[str, str] = {}
    for h, text in zip(hashes, texts, strict=True):
        if h not in cached and h not in todo:
            todo[h] = text
    fresh: dict[str, np.ndarray] = {}
    todo_hashes = list(todo)
    for start in range(0, len(todo_hashes), batch_size):
        batch = todo_hashes[start : start + batch_size]
        vectors = np.asarray(embedder.embed_documents([todo[h] for h in batch]), dtype=np.float32)
        if vectors.shape != (len(batch), embedder.dims):
            raise ValueError(
                f"{embedder.name} returned {vectors.shape}, expected {(len(batch), embedder.dims)}"
            )
        fresh.update(zip(batch, vectors, strict=True))
        log.info("embedded %d/%d", min(start + batch_size, len(todo_hashes)), len(todo_hashes))
    hits = sum(1 for h in hashes if h in cached)

    lookup = {**cached, **fresh}
    matrix = np.stack([lookup[h] for h in hashes]) if hashes else np.zeros((0, embedder.dims), np.float32)
    ids = [p.place_id for p in places]

    directory = embeddings_dir(out, date)
    vectors_path = directory / VECTORS_FILE
    write_vectors(vectors_path, ids, hashes, matrix)
    write_sidecar(directory, ids, hashes, matrix)
    if use_cache:
        keys = list(lookup)
        write_vectors(cache_path, keys, keys, np.stack([lookup[h] for h in keys]) if keys else matrix)

    manifest: dict[str, Any] = {
        "stage": "embed",
        "model": embedder.name,
        "version": embedder.version,
        "dims": embedder.dims,
        "normalized": True,
        "similarity": "cosine",
        "doc_prefix": embedder.doc_prefix,
        "query_prefix": embedder.query_prefix,
        "text_version": TEXT_VERSION,
        "count": len(ids),
        "computed": len(todo),
        "cache_hits": hits,
        "input": input_label,
        "vectors_file": VECTORS_FILE,
        "vectors_sha256": sha256_file(vectors_path),
        # The sidecar the API's load job reads (no Parquet library in Node): same rows, same order.
        "matrix_file": MATRIX_FILE,
        "matrix_sha256": sha256_file(directory / MATRIX_FILE),
        "ids_file": IDS_FILE,
        "ids_sha256": sha256_file(directory / IDS_FILE),
        "created_at": utc_now().isoformat(),
        "seconds": round(time.monotonic() - started, 2),
    }
    EmbeddingsManifest.model_validate(manifest)  # the load job would refuse anything else
    write_json(directory / MANIFEST_FILE, manifest)
    log.info(
        "embed: %d places, %d vectors computed, %d from cache (%s, %d dims)",
        len(ids),
        len(todo),
        hits,
        embedder.name,
        embedder.dims,
    )
    return EmbedResult(directory=directory, manifest=manifest)


def run_embed(
    input_path: str | Path,
    embedder: Embedder,
    out: Path,
    date: str,
    *,
    city: str | None = None,
    limit: int | None = None,
    batch_size: int = DEFAULT_BATCH_SIZE,
    use_cache: bool = True,
    summaries: Mapping[str, str] | None = None,
) -> EmbedResult:
    places = read_places(input_path, city=city, limit=limit)
    if summaries:
        # The enrich stage's summary fills a place that has none of its own.
        places = [replace(p, summary=p.summary or summaries.get(p.place_id, "")) for p in places]
        log.info("summaries: %d of %d places have one", sum(1 for p in places if p.summary), len(places))
    if not places:
        raise ValueError(f"{input_path}: no places to embed")
    return embed_places(
        places,
        build_texts(places),
        embedder,
        out,
        date,
        batch_size=batch_size,
        use_cache=use_cache,
        input_label=str(input_path).replace("\\", "/"),
    )


def load_run(directory: Path) -> tuple[dict[str, Any], list[str], np.ndarray]:
    """(manifest, ids, matrix) of a finished embed run; checks the file against the manifest."""
    manifest = read_json(directory / MANIFEST_FILE)
    path = directory / manifest["vectors_file"]
    if sha256_file(path) != manifest["vectors_sha256"]:
        raise ValueError(f"{path} does not match its manifest checksum")
    ids, _, matrix = read_vectors(path)
    if matrix.shape != (manifest["count"], manifest["dims"]):
        raise ValueError(f"{path}: shape {matrix.shape} does not match the manifest")
    # Older runs have no sidecar; when there is one it must match its own checksums and the Parquet.
    if "matrix_file" in manifest:
        for name, key in ((manifest["matrix_file"], "matrix_sha256"), (manifest["ids_file"], "ids_sha256")):
            if sha256_file(directory / name) != manifest[key]:
                raise ValueError(f"{directory / name} does not match its manifest checksum")
    return manifest, ids, matrix
