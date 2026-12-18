"""Survivorship: a cluster in, one surviving value per field out, by source precedence. One suite for
the places merge (a precedence per field) and the hotels merge (one precedence)."""

from __future__ import annotations

import pytest

from gadaboo_data.duck import connect, rows, run
from gadaboo_data.quality import licence_parts
from gadaboo_data.survivorship import licences_sql, precedence_rank_sql, record_order_sql, survivor_sql

ORDER = ["osm", "overture", "foursquare"]


@pytest.fixture()
def con():
    con = connect()
    run(
        con,
        "CREATE TABLE members (cluster VARCHAR, source VARCHAR, source_id VARCHAR, name VARCHAR, "
        "website VARCHAR, kind VARCHAR, licence VARCHAR)",
    )
    return con


def add(con, cluster, source, source_id, name=None, website=None, kind=None, licence="CC0-1.0"):
    con.execute(
        "INSERT INTO members VALUES (?, ?, ?, ?, ?, ?, ?)",
        [cluster, source, source_id, name, website, kind, licence],
    )


def survivors(con, **columns):
    select = ", ".join(f"{expr} AS {name}" for name, expr in columns.items())
    found = rows(con, f"SELECT cluster, {select} FROM members GROUP BY cluster ORDER BY cluster")
    return {r.pop("cluster"): r for r in found}


def test_the_first_source_in_the_precedence_that_has_the_field_wins(con):
    add(con, "c1", "foursquare", "f1", name="Fsq name", website="https://fsq.example")
    add(con, "c1", "overture", "o1", name="Overture name", website="https://overture.example")
    add(con, "c1", "osm", "n1", name="OSM name")  # no website: the next source's is taken
    got = survivors(con, name=survivor_sql("name", ORDER), website=survivor_sql("website", ORDER))
    assert got["c1"] == {"name": "OSM name", "website": "https://overture.example"}


def test_each_field_follows_its_own_precedence(con):
    add(con, "c1", "osm", "n1", name="OSM name", website="https://osm.example")
    add(con, "c1", "overture", "o1", name="Overture name", website="https://overture.example")
    got = survivors(
        con,
        name=survivor_sql("name", ["osm", "overture"]),
        website=survivor_sql("website", ["overture", "osm"]),
        website_source=survivor_sql("website", ["overture", "osm"], take="source"),
    )
    assert got["c1"] == {
        "name": "OSM name",
        "website": "https://overture.example",
        "website_source": "overture",
    }


def test_a_field_nobody_has_is_null_and_a_lone_record_survives_as_it_is(con):
    add(con, "c1", "foursquare", "f1", name="Only one")
    got = survivors(con, name=survivor_sql("name", ORDER), website=survivor_sql("website", ORDER))
    assert got["c1"] == {"name": "Only one", "website": None}


def test_ties_within_a_source_go_to_the_smaller_source_id_whatever_the_row_order(con):
    """Two records of one source in a cluster (near-duplicate listings) have the same rank."""
    for cluster, ids in (("c1", ("o2", "o1", "o3")), ("c2", ("o1", "o3", "o2"))):
        for source_id in ids:
            add(con, cluster, "overture", source_id, name=f"name of {source_id}")
    add(con, "c1", "foursquare", "a0", name="lower precedence, smaller id")
    got = survivors(con, name=survivor_sql("name", ORDER))
    assert got["c1"]["name"] == got["c2"]["name"] == "name of o1"


def test_the_tie_break_skips_a_record_without_the_field(con):
    add(con, "c1", "overture", "o1", name=None)
    add(con, "c1", "overture", "o2", name="second record")
    assert survivors(con, name=survivor_sql("name", ORDER))["c1"]["name"] == "second record"


def test_sources_the_precedence_does_not_name_come_last_and_tie_on_source_id(con):
    add(con, "c1", "mystery", "a1", name="unknown source a")
    add(con, "c1", "another", "a0", name="unknown source b")
    add(con, "c2", "mystery", "m1", name="unknown source")
    add(con, "c2", "foursquare", "z9", name="last named source")
    got = survivors(con, name=survivor_sql("name", ORDER))
    assert got["c1"]["name"] == "unknown source b" and got["c2"]["name"] == "last named source"
    ranks = rows(con, f"SELECT DISTINCT source, {precedence_rank_sql(ORDER)} AS rank FROM members")
    assert {r["source"]: r["rank"] for r in ranks} == {"mystery": 3, "another": 3, "foursquare": 2}


def test_where_leaves_records_out_and_a_penalty_demotes_them(con):
    add(con, "c1", "osm", "n1", kind="other")
    add(con, "c1", "foursquare", "f1", kind="hostel")
    add(con, "c2", "osm", "n2", kind="other")
    got = survivors(
        con,
        left_out=survivor_sql("kind", ORDER, where="kind <> 'other'"),
        demoted=survivor_sql("kind", ORDER, penalty="10 * CASE WHEN kind = 'other' THEN 1 ELSE 0 END"),
    )
    assert got["c1"] == {"left_out": "hostel", "demoted": "hostel"}
    assert got["c2"] == {"left_out": None, "demoted": "other"}  # demoted still wins when it is all there is


def test_record_order_numbers_a_clusters_records_best_first(con):
    add(con, "c1", "foursquare", "f1")
    add(con, "c1", "overture", "o2")
    add(con, "c1", "overture", "o1")
    add(con, "c1", "osm", "n1")
    ordered = rows(con, f"SELECT source_id FROM members ORDER BY {record_order_sql(ORDER)}")
    assert [r["source_id"] for r in ordered] == ["n1", "o1", "o2", "f1"]


def test_licences_are_split_into_ids_the_way_licence_parts_splits_them(con):
    overture = "CDLA-Permissive-2.0 AND Apache-2.0"
    add(con, "c1", "overture", "o1", licence=overture)
    add(con, "c1", "foursquare", "f1", licence="Apache-2.0")
    add(con, "c1", "osm", "n1", licence=" ODbL-1.0 ")
    got = survivors(con, licences=licences_sql())["c1"]["licences"]
    assert got == ["Apache-2.0", "CDLA-Permissive-2.0", "ODbL-1.0"]
    assert set(got) == licence_parts(overture) | licence_parts("Apache-2.0") | licence_parts(" ODbL-1.0 ")
