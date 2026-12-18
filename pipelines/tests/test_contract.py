"""The bundle format as the reader's tests see it (gadaboo_data/contract.py).

After an intended change to a bundle model, regenerate the committed copy with
    UPDATE_GOLDEN=1 uv run pytest tests/test_contract.py
and run `pnpm test` at the repo root: packages/contracts/test/pipeline-contract.test.ts then says which zod
schema has to change with it.
"""

from __future__ import annotations

import json
import os

import pytest

from gadaboo_data import bundle, bundle_enrichment, bundle_stay, taxonomy
from gadaboo_data.contract import FILES, MODELS, contract, contract_json
from gadaboo_data.enrich import schema as enrich_schema

from .conftest import FIXTURES

CONTRACT = FIXTURES / "expected" / "contract.json"


def test_the_committed_contract_is_current():
    if os.environ.get("UPDATE_GOLDEN"):
        CONTRACT.write_text(contract_json(), encoding="utf-8", newline="\n")
        pytest.skip("contract.json updated")
    assert CONTRACT.read_text(encoding="utf-8") == contract_json(), (
        "the bundle's models changed: run UPDATE_GOLDEN=1 uv run pytest tests/test_contract.py, then pnpm test "
        "at the repo root to see what packages/contracts has to change"
    )


def test_every_file_name_constant_is_exported():
    named = {
        f"{module.__name__}.{name}": value
        for module in (bundle, bundle_enrichment, bundle_stay)
        for name, value in vars(module).items()
        if name.isupper() and isinstance(value, str) and ("FILE" in name or "PARQUET" in name)
    }
    assert set(named.values()) <= set(FILES.values()), named
    assert len(set(FILES.values())) >= 11


def test_an_absent_section_is_optional_and_never_null():
    manifest = contract()["schemas"]["BundleManifest"]
    for section in ("enrichment", "stay", "covers"):
        assert section not in manifest["required"]
        assert "anyOf" not in manifest["properties"][section], section
    place = contract()["schemas"]["BundlePlace"]
    assert "cover" not in place["required"] and place["properties"]["cover"] == {
        "$ref": "#/$defs/BundleCover"
    }
    # Everything else is always written.
    assert set(place["required"]) == set(place["properties"]) - {"cover"}


#: Models whose readers ignore unknown keys, so the exported schema does too.
LOOSE = {"EmbeddingsManifest", "WikivoyageSectionsFile"}


def test_no_model_accepts_unknown_fields_except_the_loose_ones():
    for model in MODELS:
        schema = contract()["schemas"][model.__name__]
        loose = [
            name
            for name, s in {model.__name__: schema, **schema.get("$defs", {})}.items()
            if s.get("additionalProperties") is not False
            and "properties" in s  # a dict[str, X] has typed values, not unknown fields
        ]
        if model.__name__ in LOOSE:
            assert model.__name__ in loose
        else:
            assert loose == []


def test_the_vocabularies_are_the_pipelines_own():
    """The enums in the models are the ones the stages use, so the contract cannot go stale behind them."""
    schemas = json.loads(contract_json())["schemas"]
    assert tuple(schemas["BundlePlace"]["properties"]["tag"]["enum"]) == taxonomy.TAGS
    enrichment = schemas["BundleEnrichment"]["properties"]
    assert enrichment["summary"]["maxLength"] == enrich_schema.MAX_SUMMARY_CHARS
    assert enrichment["tags"]["maxItems"] == enrich_schema.MAX_TAGS

    def options(field: str) -> tuple[str, ...]:
        return tuple(next(o["enum"] for o in enrichment[field]["anyOf"] if "enum" in o))

    assert options("best_time") == enrich_schema.BEST_TIMES
    assert options("price_level") == enrich_schema.PRICE_LEVELS
    assert tuple(enrichment["good_for"]["items"]["enum"]) == enrich_schema.GOOD_FOR
