"""The bundle's format as one JSON document, for the reader's tests.

    python -m gadaboo_data.contract            print it
    UPDATE_GOLDEN=1 uv run pytest tests/test_contract.py   rewrite the committed copy

The pydantic models are the definition. This exports them (JSON Schema, as they are written) together with
the bundle's file names and format number to `pipelines/tests/fixtures/expected/contract.json`.
tests/test_contract.py fails when that file is out of date, and packages/contracts/test/pipeline-contract.test.ts
fails when a zod schema the API reads a bundle with has a different field, optionality, enum, length, range or
pattern. Change a model, regenerate the file, and the TypeScript test says what to change on the other side.
"""

from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel

from . import bundle, bundle_enrichment, bundle_stay
from .covers import BundleCityCover
from .embed.run import MANIFEST_FILE as EMBEDDINGS_MANIFEST_FILE
from .embed.run import EmbeddingsManifest
from .extract.wikivoyage_sections import WikivoyageSectionsFile

#: The models a reader parses a file (or a line of a file) with.
MODELS: tuple[type[BaseModel], ...] = (
    bundle.BundleManifest,
    bundle.BundlePlace,
    bundle.BundleSourceInfo,
    bundle_enrichment.BundleEnrichment,
    BundleCityCover,
    bundle_stay.BundleStayUnit,
    bundle_stay.BundleHotel,
    EmbeddingsManifest,
    WikivoyageSectionsFile,  # not a bundle file: seed/wikivoyage-sections.json, which the API reads the same way
)

#: Every file name both sides know, under the name of the constant that holds it here.
FILES: dict[str, str] = {
    "PLACES_FILE": bundle.PLACES_FILE,
    "PARQUET_FILE": bundle.PARQUET_FILE,
    "SOURCES_FILE": bundle.SOURCES_FILE,
    "MANIFEST_FILE": bundle.MANIFEST_FILE,
    "CITY_COVERS_FILE": bundle.CITY_COVERS_FILE,
    "ENRICHMENT_FILE": bundle_enrichment.ENRICHMENT_FILE,
    "ENRICHMENT_PARQUET_FILE": bundle_enrichment.ENRICHMENT_PARQUET_FILE,
    "STAY_UNIT_FILE": bundle_stay.STAY_UNIT_FILE,
    "HOTELS_FILE": bundle_stay.HOTELS_FILE,
    "STAY_UNIT_PARQUET": bundle_stay.STAY_UNIT_PARQUET,
    "HOTELS_PARQUET": bundle_stay.HOTELS_PARQUET,
    "EMBEDDINGS_MANIFEST_FILE": EMBEDDINGS_MANIFEST_FILE,
}

_NOISE = ("title", "default", "description")


def _absent_when_none(model: type[BaseModel]) -> set[str]:
    return {name for name, info in model.model_fields.items() if info.exclude_if is not None}


def _tidy(node: Any) -> Any:
    """Drop what says nothing about the wire (titles, defaults, docstrings)."""
    if isinstance(node, list):
        return [_tidy(item) for item in node]
    if not isinstance(node, dict):
        return node
    out = {}
    for key, value in node.items():
        if key == "properties":  # field names, not keywords: a field called "title" stays
            out[key] = {name: _tidy(schema) for name, schema in value.items()}
        elif key not in _NOISE:
            out[key] = _tidy(value)
    return out


def _models_by_name(models: tuple[type[BaseModel], ...]) -> dict[str, type[BaseModel]]:
    """`models` and every model they nest, by class name (the key pydantic uses in $defs)."""
    found: dict[str, type[BaseModel]] = {}

    def visit(annotation: Any) -> None:
        if isinstance(annotation, type) and issubclass(annotation, BaseModel):
            if annotation.__name__ not in found:
                found[annotation.__name__] = annotation
                for info in annotation.model_fields.values():
                    visit(info.annotation)
            return
        for arg in getattr(annotation, "__args__", ()):
            visit(arg)

    for model in models:
        visit(model)
    return found


def _as_written(schema: dict[str, Any], model: type[BaseModel]) -> None:
    """A field that is left out when it is None (wire.absent_when_none) is optional on the wire and never null."""
    for name in _absent_when_none(model):
        prop = schema["properties"][name]
        kept = [option for option in prop.pop("anyOf") if option != {"type": "null"}]
        prop.update(kept[0] if len(kept) == 1 else {"anyOf": kept})
        schema["required"] = [r for r in schema.get("required", []) if r != name]


def contract() -> dict[str, Any]:
    by_name = _models_by_name(MODELS)
    schemas: dict[str, Any] = {}
    for model in MODELS:
        schema = model.model_json_schema(mode="serialization")
        _as_written(schema, model)
        for name, definition in schema.get("$defs", {}).items():
            _as_written(definition, by_name[name])
        schemas[model.__name__] = _tidy(schema)
    return {
        "about": "Written by gadaboo_data.contract from the pipeline's pydantic models. Do not edit: run "
        "UPDATE_GOLDEN=1 uv run pytest tests/test_contract.py in pipelines/.",
        "format": bundle.FORMAT_VERSION,
        "files": FILES,
        "schemas": schemas,
    }


def contract_json() -> str:
    return json.dumps(contract(), ensure_ascii=False, indent=2) + "\n"


if __name__ == "__main__":
    print(contract_json(), end="")
