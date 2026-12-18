"""The staging chain (staging.py), one step at a time on tiny in-memory tables, and the three places
where the places and hotels copies of it used to differ without saying so.

Places (stage.py) and hotels (stay/hotels.py) both run this chain; their own tests cover their
projections and category CSVs.
"""

from __future__ import annotations

from datetime import date

import pytest

from gadaboo_data.cities import City, Country
from gadaboo_data.duck import connect, rows, run, scalar
from gadaboo_data.raw_manifest import RawManifest
from gadaboo_data.registry import SourceEntry
from gadaboo_data.staging import (
    NAME_LANG_TYPE,
    PRE_COLUMNS,
    assign_cities,
    chain_counts,
    classify,
    deduplicate,
    drop_closed,
    kept_sql,
    load_cities_table,
    load_raw_files_table,
    locate,
    project,
    run_chain,
    shared_columns,
)
from gadaboo_data.stay.hotels import kind_classifier
from gadaboo_data.taxonomy import CategoryMap

TOKYO = City("TYO", "Tokyo", "JP", 35.68, 139.76, "city", 25)
OSAKA = City("OSA", "Osaka", "JP", 34.69, 135.50, "city", 25)
SEOUL = City("SEL", "Seoul", "KR", 37.57, 126.98, "city", 25)
COUNTRIES = {
    "JP": Country("JP", 122.0, 24.0, 146.0, 46.0, ("ja",)),
    "KR": Country("KR", 124.0, 33.0, 132.0, 39.0, ("ko",)),
}
ENTRY = SourceEntry(
    name="Test source",
    url="https://example.org",
    access="download",
    licence="CC0-1.0",
    licence_urls=["https://example.org/licence"],
    attribution="Test",
    terms_checked_on=date(2026, 11, 1),
    terms_urls=["https://example.org/terms"],
    allowed_uses=["test"],
)
FILE_TIME = "2026-11-18T03:00:00+00:00"
MANIFEST_TIME = "2026-11-18T09:00:00+00:00"
MANIFEST = RawManifest.model_validate(
    {
        "fetched_at": MANIFEST_TIME,
        "files": {
            "TYO.parquet": {"city": "TYO", "fetched_at": FILE_TIME},
            "OSA.parquet": {"city": "OSA", "fetched_at": FILE_TIME},
        },
    }
)
CMAP = CategoryMap(source="test", style="exact", rules={"museum": "museum", "office": "exclude"})
TYPES = {"source_id": "VARCHAR", "name": "VARCHAR", "category": "VARCHAR"}
COLUMNS = {"source_id": "p.source_id", "name": "p.name", "category": "p.category"}


def row(source_id: str, **over) -> dict:
    base = {
        "source_id": source_id,
        "name_raw": f"Place {source_id}",
        "names_by_lang": [],
        "category_primary": "museum",
        "category_hierarchy": None,
        "lat": TOKYO.lat,
        "lon": TOKYO.lon,
        "country": None,
        "address": None,
        "website": None,
        "phone": None,
        "licence": None,
        "closed": False,
        "raw_file": "/data/raw/test/2026-11-18/TYO.parquet",
    }
    assert set(over) <= set(base)
    return {**base, **over}


@pytest.fixture()
def con():
    con = connect()
    load_cities_table(con, [TOKYO, OSAKA, SEOUL], COUNTRIES)
    run(
        con,
        f"""CREATE TABLE pre (source_id VARCHAR, name_raw VARCHAR, names_by_lang {NAME_LANG_TYPE},
              category_primary VARCHAR, category_hierarchy VARCHAR[], lat DOUBLE, lon DOUBLE, country VARCHAR,
              address VARCHAR, website VARCHAR, phone VARCHAR, licence VARCHAR, closed BOOLEAN,
              raw_file VARCHAR)""",
    )
    return con


def load(con, *records: dict) -> None:
    con.executemany(
        f"INSERT INTO pre VALUES ({', '.join('?' * len(PRE_COLUMNS))})",
        [[r[c] for c in PRE_COLUMNS] for r in records],
    )


def ids(con, table: str, where: str = "true") -> list[str]:
    return [r["source_id"] for r in rows(con, f"SELECT source_id FROM {table} WHERE {where} ORDER BY 1")]


def through(con, step: str) -> None:
    """Run the chain's steps up to and including `step`."""
    steps = {
        "deduplicate": lambda: deduplicate(con),
        "drop_closed": lambda: drop_closed(con),
        "assign_cities": lambda: assign_cities(con),
        "locate": lambda: locate(con, MANIFEST.cities()),
        "classify": lambda: classify(con, CMAP.resolve),
    }
    for name, run_step in steps.items():
        run_step()
        if name == step:
            return
    raise AssertionError(step)


# --- the steps ---------------------------------------------------------------------------------------


def test_deduplicate_keeps_one_row_per_source_id_from_the_first_raw_file(con):
    load(
        con,
        row("a", name_raw="from Tokyo's file", raw_file="/raw/TYO.parquet"),
        row("a", name_raw="from Osaka's file", raw_file="/raw/OSA.parquet"),
        row("b"),
    )
    through(con, "deduplicate")
    assert rows(con, "SELECT source_id, name_raw FROM uniq ORDER BY 1") == [
        {"source_id": "a", "name_raw": "from Osaka's file"},
        {"source_id": "b", "name_raw": "Place b"},
    ]


def test_drop_closed_removes_closed_places_after_deduplicating(con):
    load(con, row("open"), row("shut", closed=True))
    through(con, "drop_closed")
    assert ids(con, "uniq") == ["open", "shut"] and ids(con, "open_places") == ["open"]


def test_assign_cities_takes_the_nearest_city_in_range_and_checks_the_country(con):
    load(
        con,
        row("tokyo"),
        row("osaka", lat=OSAKA.lat + 0.01, lon=OSAKA.lon),
        row("nowhere", lat=0.0, lon=0.0),
        row("wrong-country", country="KR"),
        row("right-country", country="JP"),
    )
    through(con, "assign_cities")
    got = {r["source_id"]: (r["city_code"], r["country_ok"]) for r in rows(con, "SELECT * FROM assigned")}
    assert got == {
        "tokyo": ("TYO", True),
        "osaka": ("OSA", True),
        "nowhere": (None, False),
        "wrong-country": ("TYO", False),
        "right-country": ("TYO", True),
    }


def test_locate_keeps_extracted_cities_and_normalises_the_name(con):
    load(
        con,
        row("kept", name_raw="  \uff34\uff4f\uff4b\uff59\uff4f   Tower "),
        row("other-city", lat=SEOUL.lat, lon=SEOUL.lon),  # Seoul is not in the manifest's cities
        row("nowhere", lat=0.0, lon=0.0),
        row("wrong-country", country="KR"),
        row("hier", category_primary="a", category_hierarchy=["x", "y"]),
    )
    through(con, "locate")
    assert ids(con, "located") == ["hier", "kept"]
    found = {r["source_id"]: r for r in rows(con, "SELECT source_id, name, cat_key FROM located")}
    assert found["kept"]["name"] == "Tokyo Tower" and found["kept"]["cat_key"] == "museum|"
    assert found["hier"]["cat_key"] == "a|x > y"


def test_classify_maps_each_distinct_category_once_and_keeps_every_row_with_a_status(con):
    load(
        con,
        row("m1"),
        row("m2"),
        row("office", category_primary="office"),
        row("unknown", category_primary="shed"),
        row("none", category_primary=None),
    )
    calls: list[str | None] = []

    def counting(primary, hierarchy):
        calls.append(primary)
        return CMAP.resolve(primary, hierarchy)

    through(con, "locate")
    classify(con, counting)
    assert sorted(calls, key=str) == [None, "museum", "office", "shed"]
    got = {r["source_id"]: (r["category"], r["status"]) for r in rows(con, "SELECT * FROM categorised")}
    assert got == {
        "m1": ("museum", "mapped"),
        "m2": ("museum", "mapped"),
        "office": (None, "excluded"),
        "unknown": (None, "unmapped"),
        "none": (None, "uncategorised"),
    }


def test_project_casts_the_callers_columns_and_drops_rows_without_a_name(con):
    load(con, row("named"), row("unnamed", name_raw="  "))
    through(con, "classify")
    load_raw_files_table(con, MANIFEST)
    project(con, COLUMNS, TYPES, unmapped="drop")
    assert rows(con, "SELECT * FROM staged") == [
        {"source_id": "named", "name": "Place named", "category": "museum"}
    ]
    with pytest.raises(AssertionError, match="out of order"):
        project(con, COLUMNS, dict(reversed(TYPES.items())), unmapped="drop")


def test_the_whole_chain_and_its_counts(con):
    load(
        con,
        row("a"),
        row("a", raw_file="/raw/OSA.parquet"),
        row("shut", closed=True),
        row("nowhere", lat=0.0, lon=0.0),
        row("wrong-country", country="KR"),
        row("seoul", lat=SEOUL.lat, lon=SEOUL.lon),
        row("office", category_primary="office"),
        row("unnamed", name_raw=None),
    )
    run_chain(con, manifest=MANIFEST, classifier=CMAP.resolve, columns=COLUMNS, types=TYPES, unmapped="drop")
    assert ids(con, "staged") == ["a"]
    assert chain_counts(con) == {
        "raw_rows": 8,
        "unique_rows": 7,
        "duplicate_rows": 1,
        "closed": 1,
        "no_city": 1,
        "country_mismatch": 1,
        "located": 3,  # a, office, unnamed (seoul is located in a city that was not extracted)
        "staged_rows": 1,
    }


def test_the_chain_names_what_a_projection_lacks(con):
    run(con, "ALTER TABLE pre DROP COLUMN closed")
    with pytest.raises(AssertionError, match="closed"):
        run_chain(
            con, manifest=MANIFEST, classifier=CMAP.resolve, columns=COLUMNS, types=TYPES, unmapped="drop"
        )


# --- the three differences between the old copies ----------------------------------------------------


def staged_names(con, **over) -> dict:
    load(con, row("x", **over))
    through(con, "classify")
    load_raw_files_table(con, MANIFEST)
    columns = shared_columns("test", "2026-11-18", ENTRY, MANIFEST)
    picked = {c: columns[c] for c in ("name", "name_local", "name_en")}
    project(con, picked, dict.fromkeys(picked, "VARCHAR"), unmapped="drop")
    return rows(con, "SELECT * FROM staged")[0]


def test_decision_1_a_name_variant_tagged_local_is_the_local_name_for_every_caller(con):
    """The places copy read the pseudo-language 'local' (Wikidata's local label, Wikivoyage's `alt`) as a
    local name and the hotels copy did not. No hotel source emits 'local', so nothing was lost; the rule
    is now one, so a lodging source that tags a name 'local' gets the same treatment as a place source."""
    names = staged_names(con, name_raw="Senso-ji", names_by_lang=[{"language": "local", "value": "浅草寺"}])
    assert names == {"name": "Senso-ji", "name_local": "浅草寺", "name_en": "Senso-ji"}


def test_the_local_name_is_in_a_language_of_the_citys_country_and_english_is_english(con):
    variants = [
        {"language": "ko", "value": "센소지"},  # not a language of Japan
        {"language": "ja", "value": "浅草寺"},
        {"language": "en-GB", "value": "Sensoji Temple"},
    ]
    names = staged_names(con, name_raw="Senso-ji", names_by_lang=variants)
    assert names == {"name": "Senso-ji", "name_local": "浅草寺", "name_en": "Sensoji Temple"}


def test_without_variants_the_script_of_the_primary_name_decides(con):
    assert staged_names(con, name_raw="浅草寺") == {"name": "浅草寺", "name_local": "浅草寺", "name_en": None}


def fetched(con) -> dict[str, tuple[bool, bool]]:
    """source_id -> (fetch time is the file's, fetch time is the manifest's)."""
    load_raw_files_table(con, MANIFEST)
    columns = shared_columns("test", "2026-11-18", ENTRY, MANIFEST)
    picked = {c: columns[c] for c in ("source_id", "fetched_at", "raw_ref")}
    types = {"source_id": "VARCHAR", "fetched_at": "TIMESTAMPTZ", "raw_ref": "VARCHAR"}
    project(con, picked, types, unmapped="drop")
    found = rows(
        con,
        f"""SELECT source_id, fetched_at = CAST('{FILE_TIME}' AS TIMESTAMPTZ) AS file_time,
                   fetched_at = CAST('{MANIFEST_TIME}' AS TIMESTAMPTZ) AS manifest_time FROM staged""",
    )
    return {r["source_id"]: (r["file_time"], r["manifest_time"]) for r in found}


def test_decision_2_a_row_whose_raw_file_is_not_in_the_manifest_is_kept_with_the_manifests_fetch_time(con):
    """The places copy joined raw_files with an inner JOIN, so such a row vanished after every count had
    been taken (and took its place with it when deduplication had preferred that file's copy). The
    hotels copy used a LEFT JOIN and fell back to the manifest's fetch time. Both now do the latter."""
    load(con, row("listed"), row("unlisted", raw_file="/data/raw/test/2026-11-18/EXTRA.parquet"))
    through(con, "classify")
    assert fetched(con) == {"listed": (True, False), "unlisted": (False, True)}
    assert scalar(con, "SELECT raw_ref FROM staged WHERE source_id = 'unlisted'") == (
        "raw/test/2026-11-18/EXTRA.parquet"
    )
    counts = chain_counts(con)
    assert counts["staged_rows"] == counts["located"] == 2  # the counts add up again


def test_a_file_entry_without_a_fetch_time_also_falls_back_to_the_manifests(con):
    load(con, row("x"))
    through(con, "classify")
    run(con, "CREATE TABLE raw_files (file VARCHAR, fetched_at TIMESTAMPTZ)")
    manifest = RawManifest.model_validate(
        {"fetched_at": MANIFEST_TIME, "files": {"TYO.parquet": {"city": "TYO"}}}
    )
    load_raw_files_table(con, manifest)
    columns = shared_columns("test", "2026-11-18", ENTRY, manifest)
    project(con, {"fetched_at": columns["fetched_at"]}, {"fetched_at": "TIMESTAMPTZ"}, unmapped="drop")
    assert scalar(con, f"SELECT fetched_at = CAST('{MANIFEST_TIME}' AS TIMESTAMPTZ) FROM staged")


def kept(con, classifier, unmapped) -> dict[str, str | None]:
    load(
        con,
        row("mapped"),
        row("excluded", category_primary="office"),
        row("unmapped", category_primary="shed"),
        row("uncategorised", category_primary=None),
    )
    run_chain(con, manifest=MANIFEST, classifier=classifier, columns=COLUMNS, types=TYPES, unmapped=unmapped)
    return {r["source_id"]: r["category"] for r in rows(con, "SELECT * FROM staged")}


def test_decision_3_places_drop_a_category_with_no_rule(con):
    """Intended, and now an argument: a place cannot be shown without a Gadaboo category."""
    assert kept(con, CMAP.resolve, "drop") == {"mapped": "museum"}
    assert kept_sql("drop") == "p.status = 'mapped'"


def test_decision_3_hotels_keep_a_category_with_no_rule_as_kind_other(con):
    """Intended, and now an argument: a row that passed the lodging filter is lodging whatever its kind.
    Rows mapped to `exclude` (campsites) go for both callers."""
    assert kept(con, kind_classifier(CMAP), "keep") == {
        "mapped": "museum",
        "unmapped": "other",
        "uncategorised": "other",
    }
    assert kept_sql("keep") == "p.status <> 'excluded'"
