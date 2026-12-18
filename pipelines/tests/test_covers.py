"""The covers step (P5): thumbnail URLs, parsing the recorded Wikidata and Commons answers, the step end to end
with a fake fetcher, and the bundle with covers. No network: tests/fixtures/covers/ holds the answers."""

from __future__ import annotations

import gzip
import json
import os
import re
import shutil
from pathlib import Path
from typing import Any

import pytest

from gadaboo_data.cities import City
from gadaboo_data.covers import (
    BundleCityCover,
    BundleCover,
    build_covers,
    city_query,
    commons_thumb_url,
    file_from_wikidata,
    find_covers,
    parse_city_images,
    parse_commons,
    parse_place_images,
    places_query,
    plain_text,
    read_covers,
)
from gadaboo_data.layout import covers_file

from .conftest import FIXTURE_DATE, FIXTURES

COVER_FIXTURES = FIXTURES / "covers"
TOKYO = City("TYO", "Tokyo", "JP", 35.6812, 139.7671, "city", 25.0)
OSAKA = City("OSA", "Osaka", "JP", 34.6937, 135.5023, "city", 40.0)
SAPPORO = City("SPK", "Sapporo", "JP", 43.0618, 141.3545, "city", 25.0)


def recorded(name: str) -> Any:
    return json.loads((COVER_FIXTURES / name).read_text(encoding="utf-8"))


class FakeFetcher:
    """Serves the recorded answers, narrowed to what was asked, and counts the requests."""

    def __init__(self) -> None:
        self.queries: list[str] = []
        self.titles: list[list[str]] = []

    def sparql(self, query: str) -> list[dict[str, dict[str, str]]]:
        self.queries.append(query)
        if "VALUES ?item" in query:
            asked = set(re.findall(r"wd:(Q\d+)", query))
            return [
                b
                for b in recorded("places_sparql.json")["results"]["bindings"]
                if b["item"]["value"].rsplit("/", 1)[-1] in asked
            ]
        for name in ("Tokyo", "Osaka"):
            if f'rdfs:label "{name}"@en' in query:
                return recorded(f"city_{name.lower()}_sparql.json")["results"]["bindings"]
        return []

    def commons(self, titles: list[str]) -> dict[str, Any]:
        self.titles.append(titles)
        body = recorded("commons_imageinfo.json")
        asked = {f"File:{t}" for t in titles}
        body["query"]["pages"] = [p for p in body["query"]["pages"] if p["title"] in asked]
        return body


# --- URLs and parsing ---------------------------------------------------------------------------------


def test_thumb_urls_follow_the_commons_layout():
    # md5("Example.jpg") starts with a9: Commons keeps it under /a/a9/.
    assert (
        commons_thumb_url("Example.jpg", 320)
        == "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/320px-Example.jpg"
    )
    # Spaces become underscores before hashing, "File:" is dropped, and the name is percent-encoded.
    url = commons_thumb_url("File:Skyscrapers of Shinjuku 2009 January.jpg", 640)
    assert url.endswith(
        "/Skyscrapers_of_Shinjuku_2009_January.jpg/640px-Skyscrapers_of_Shinjuku_2009_January.jpg"
    )
    assert commons_thumb_url("Osaka Tenmangū.jpg", 1280).endswith(
        "/Osaka_Tenmang%C5%AB.jpg/1280px-Osaka_Tenmang%C5%AB.jpg"
    )
    # An SVG is served as a PNG.
    assert commons_thumb_url("Glico logo.svg", 320).endswith("/320px-Glico_logo.svg.png")


def test_file_names_come_out_of_special_filepath_urls():
    assert (
        file_from_wikidata("http://commons.wikimedia.org/wiki/Special:FilePath/Ikune-jinja%20haiden.JPG")
        == "Ikune-jinja haiden.JPG"
    )
    assert file_from_wikidata("File:some_photo.jpg") == "Some photo.jpg"
    assert file_from_wikidata(None) is None


def test_plain_text_strips_html_and_shortens():
    assert plain_text('<a href="//commons.wikimedia.org/wiki/User:Morio">Morio</a>') == "Morio"
    assert plain_text('<span class="fn">Chris 73</span> &amp; friends') == "Chris 73 & friends"
    assert plain_text("  ") is None
    assert plain_text("x" * 100) == "x" * 79 + "…"


def test_place_images_keep_the_first_file_of_each_item():
    images = parse_place_images(recorded("places_sparql.json")["results"]["bindings"])
    assert images["Q385793"] == "Osaka Tenmangu honden 2011.jpg"
    assert images["Q11574575"] == "Ikune-jinja haiden.JPG"


def test_city_candidates_are_the_image_then_the_banner():
    candidates = parse_city_images(recorded("city_osaka_sparql.json")["results"]["bindings"])
    assert [(c.qid, c.property, c.file) for c in candidates] == [
        ("Q35765", "P18", "Osaka Castle 02bs3200.jpg"),
        ("Q35765", "P948", "Osaka banner Dotonbori.jpg"),
    ]


def test_commons_answers_become_credited_covers():
    covers = parse_commons(recorded("commons_imageinfo.json"))
    tenmangu = covers["Osaka Tenmangu honden 2011.jpg"]
    assert tenmangu == BundleCover(
        file="Osaka Tenmangu honden 2011.jpg",
        width=4000,
        height=3000,
        author="663highland",
        licence="CC BY 2.5",
        licence_url="https://creativecommons.org/licenses/by/2.5",
    )
    # A missing page, an SVG logo and a file with no licence are never covers.
    assert "Zeneiji deleted photo.jpg" not in covers
    assert "Glico logo.svg" not in covers
    assert "Osaka Castle 02bs3200.jpg" not in covers
    # Only http(s) licence links are kept.
    assert covers["Osaka banner Dotonbori.jpg"].licence_url is None


def test_queries_name_the_items_and_the_city():
    assert "wd:Q1 wd:Q42" in places_query(["Q1", "Q42"])
    q = city_query(OSAKA)
    assert 'rdfs:label "Osaka"@en' in q and 'wikibase:radius "30.0"' in q and "Point(135.5023 34.6937)" in q
    assert '\\"' in city_query(City("ABC", 'A "quoted" town', "JP", 1, 2, "town", 10))


# --- the step -----------------------------------------------------------------------------------------


def test_the_step_writes_covers_and_reuses_them(tmp_path: Path):
    out = tmp_path / "out"
    fetcher = FakeFetcher()
    qids = ["Q385793", "Q11574575", "Q117794301", "Q910100", "Q910101"]
    path, result = build_covers(
        out,
        FIXTURE_DATE,
        cities=[TOKYO, OSAKA, SAPPORO],
        fetcher=fetcher,
        qids=qids,
        fetched_at="2026-12-15T00:00:00Z",
    )
    assert path == covers_file(out, FIXTURE_DATE)
    assert result.places["Q385793"] and result.places["Q385793"].author == "663highland"
    assert result.places["Q11574575"] and result.places["Q11574575"].licence == "CC0"
    assert result.places["Q117794301"] is None  # only a logo
    assert result.places["Q910100"] is None and result.places["Q910101"] is None
    by_city = {c.city_code: c for c in result.cities}
    assert by_city["TYO"] == BundleCityCover(
        city_code="TYO",
        qid="Q1490",
        property="P18",
        cover=BundleCover(
            file="Skyscrapers of Shinjuku 2009 January.jpg",
            width=3872,
            height=2592,
            author="Morio",
            licence="CC BY-SA 3.0",
            licence_url="https://creativecommons.org/licenses/by-sa/3.0",
        ),
    )
    # Osaka's photo has no licence, so its Wikivoyage banner is the cover.
    assert by_city["OSA"].property == "P948" and by_city["OSA"].cover.file == "Osaka banner Dotonbori.jpg"
    assert "SPK" not in by_city and result.checked_cities == ["OSA", "SPK", "TYO"]
    assert read_covers(path) == result
    assert len(fetcher.queries) == 4 and len(fetcher.titles) == 1

    # A later run asks only about what is new.
    later = "2026-12-20"
    again = FakeFetcher()
    _, second = build_covers(out, later, cities=[TOKYO, OSAKA], fetcher=again, qids=[*qids, "Q999"])
    assert len(again.queries) == 1 and "wd:Q999" in again.queries[0] and not again.titles
    assert second.places["Q385793"] == result.places["Q385793"] and second.places["Q999"] is None
    assert find_covers(out, later) == (covers_file(out, later), later)
    assert find_covers(out, "2026-12-01") == (covers_file(out, FIXTURE_DATE), FIXTURE_DATE)

    # --refresh asks again.
    fresh = FakeFetcher()
    build_covers(out, later, cities=[TOKYO], fetcher=fresh, qids=["Q385793"], refresh=True)
    assert len(fresh.queries) == 2


# --- in the bundle ------------------------------------------------------------------------------------


@pytest.fixture()
def bundle_parts(staged_out: Path, tmp_path: Path, registry):
    pytest.importorskip("h3")  # the bundle stage reads the stay tables
    from gadaboo_data.curation import curate

    from .test_bundle import golden_config, matched_copy

    out = matched_copy(staged_out, tmp_path, registry)
    cfg = golden_config()
    curate(out, FIXTURE_DATE, config=cfg)
    return out, cfg


def test_a_bundle_carries_place_and_city_covers(bundle_parts, registry):
    from gadaboo_data.bundle import (
        CITY_COVERS_FILE,
        MANIFEST_FILE,
        PLACES_FILE,
        build_bundle,
        bundle_report,
        read_city_covers,
        read_places,
        verify_bundle,
    )

    out, cfg = bundle_parts
    build_covers(
        out, FIXTURE_DATE, cities=[TOKYO, OSAKA], fetcher=FakeFetcher(), fetched_at="2026-11-18T10:00:00Z"
    )
    path, manifest = build_bundle(out, FIXTURE_DATE, registry=registry, config=cfg, parquet=False, stay=False)

    assert manifest.checks.passed
    places = read_places(path / PLACES_FILE)
    with_cover = {p.wikidata_qid: p.cover for p in places if p.cover}
    assert set(with_cover) == {"Q385793", "Q11574575"}
    assert with_cover["Q385793"].file == "Osaka Tenmangu honden 2011.jpg"
    # Lines of places without a cover have no cover key at all.
    with gzip.open(path / PLACES_FILE, "rt", encoding="utf-8") as fh:
        lines = [json.loads(line) for line in fh]
    assert sum("cover" in line for line in lines) == 2
    assert all(line["cover"]["licence"] for line in lines if "cover" in line)

    cities = read_city_covers(path / CITY_COVERS_FILE)
    assert [(c.city_code, c.property) for c in cities] == [("OSA", "P948"), ("TYO", "P18")]
    assert manifest.covers is not None
    assert manifest.covers.model_dump() == {"places": 2, "cities": 2, "source_date": FIXTURE_DATE}
    assert next(f for f in manifest.files if f.name == CITY_COVERS_FILE).rows == 2
    assert {r.name: r.status for r in manifest.checks.results}["covers.coverage"] == "info"
    assert json.loads((path / MANIFEST_FILE).read_text(encoding="utf-8"))["covers"]["cities"] == 2
    assert verify_bundle(path).covers == manifest.covers
    assert "2 cities have a cover photo" in bundle_report(manifest)


def test_a_bundle_without_covers_has_no_cover_keys(bundle_parts, registry):
    from gadaboo_data.bundle import CITY_COVERS_FILE, MANIFEST_FILE, PLACES_FILE, build_bundle

    out, cfg = bundle_parts
    path, manifest = build_bundle(out, FIXTURE_DATE, registry=registry, config=cfg, parquet=False, stay=False)
    assert manifest.covers is None and not (path / CITY_COVERS_FILE).exists()
    assert "covers" not in json.loads((path / MANIFEST_FILE).read_text(encoding="utf-8"))
    with gzip.open(path / PLACES_FILE, "rt", encoding="utf-8") as fh:
        assert not any("cover" in json.loads(line) for line in fh)
    assert not any(r.name.startswith("covers.") for r in manifest.checks.results)


# --- the committed bundle with covers -----------------------------------------------------------------

EXPECTED_COVERS_BUNDLE = FIXTURES / "expected" / "bundle-covers" / FIXTURE_DATE


def test_golden_bundle_with_covers(bundle_parts, registry):
    """A second, smaller committed bundle (no stay tables, no enrichment) whose places and cities carry covers,
    so packages/contracts parses covers the pipeline really wrote. Regenerate with
    UPDATE_GOLDEN=1 uv run pytest tests/test_covers.py"""
    from gadaboo_data.bundle import CITY_COVERS_FILE, MANIFEST_FILE, PLACES_FILE, SOURCES_FILE, build_bundle
    from gadaboo_data.bundle import verify_bundle as verify
    from gadaboo_data.checks import check

    from .test_bundle import CREATED_AT, normalised_manifest

    out, cfg = bundle_parts
    check(out, FIXTURE_DATE, registry=registry, baseline=None)  # the staging checks, as in a real run
    build_covers(
        out, FIXTURE_DATE, cities=[TOKYO, OSAKA], fetcher=FakeFetcher(), fetched_at="2026-11-18T10:00:00Z"
    )
    path, _ = build_bundle(
        out, FIXTURE_DATE, registry=registry, config=cfg, created_at=CREATED_AT, parquet=False, stay=False
    )
    if os.environ.get("UPDATE_GOLDEN"):
        shutil.rmtree(EXPECTED_COVERS_BUNDLE, ignore_errors=True)
        shutil.copytree(path, EXPECTED_COVERS_BUNDLE)
        pytest.skip("golden bundle with covers updated")
    assert sorted(p.name for p in EXPECTED_COVERS_BUNDLE.iterdir()) == sorted(p.name for p in path.iterdir())
    assert normalised_manifest(path / MANIFEST_FILE) == normalised_manifest(
        EXPECTED_COVERS_BUNDLE / MANIFEST_FILE
    )
    for name in (CITY_COVERS_FILE, SOURCES_FILE):
        assert (path / name).read_text(encoding="utf-8") == (EXPECTED_COVERS_BUNDLE / name).read_text(
            encoding="utf-8"
        ), name
    with (
        gzip.open(path / PLACES_FILE, "rt", encoding="utf-8") as a,
        gzip.open(EXPECTED_COVERS_BUNDLE / PLACES_FILE, "rt", encoding="utf-8") as b,
    ):
        assert a.read() == b.read()
    committed = verify(EXPECTED_COVERS_BUNDLE)
    assert committed.checks.passed and committed.covers is not None and committed.covers.places == 2
