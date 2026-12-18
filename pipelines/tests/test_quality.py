"""The shared quality rules (quality.py) on small in-memory rows: what "the same name within 50 m", a
registered licence, the country box and a count against the last run mean, and how checks are run."""

import logging
import math
import shutil
from functools import partial

import pytest

from gadaboo_data import quality
from gadaboo_data.checks import CheckContext, check_duplicate_golden, check_golden_licences
from gadaboo_data.cities import load_cities, load_countries
from gadaboo_data.duck import connect, rows, run, scalar
from gadaboo_data.layout import read_json, write_json
from gadaboo_data.quality import (
    CheckReport,
    CheckResult,
    count_status,
    counts_vs_previous,
    duplicate_name_key,
    in_country_box,
    latest_passed,
    licence_parts,
    load_countries_table,
    named,
    outside_country_box_sql,
    run_checks,
    same_name_nearby,
    same_name_nearby_sql,
    share_status,
    unregistered_licences,
    with_name_key_sql,
)
from gadaboo_data.stay import checks as stay_checks
from gadaboo_data.stay.layout import stay_checks_file, stay_stats_file

from .conftest import FIXTURE_DATE

log = logging.getLogger("test")
M_PER_DEG_LAT = 111_195.0
FULL_WIDTH = "\uff34\uff4f\uff4b\uff59\uff4f\u3000\uff34\uff4f\uff57\uff45\uff52"  # "Tokyo Tower" in full-width letters with an ideographic space


def east(lat: float, lon: float, metres: float) -> float:
    """The longitude `metres` east of (lat, lon)."""
    return lon + metres / (M_PER_DEG_LAT * math.cos(math.radians(lat)))


# --- the same name ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("Café Lumière", "CAFÉ LUMIÈRE"),
        ("Schloßstraße", "SCHLOSSSTRASSE"),  # equal under casefold, not under lower()
        (FULL_WIDTH, "tokyo tower"),  # full-width letters and the ideographic space (NFKC)
        ("  Blue   Mosque ", "blue mosque"),
        ("東京タワー", "東京タワー"),
    ],
)
def test_names_that_are_the_same(a, b):
    assert duplicate_name_key(a) == duplicate_name_key(b)


def test_names_that_differ():
    assert duplicate_name_key("Blue Mosque") != duplicate_name_key("Blue Mosque Café")
    assert duplicate_name_key("Ayasofya") != duplicate_name_key("Aya Sofya")  # spacing inside a word is kept
    assert duplicate_name_key(None) is None


def test_sql_and_python_share_the_name_key():
    con = connect()
    names = ["Schloßstraße", "SCHLOSSSTRASSE", FULL_WIDTH, "İstanbul Modern", " a  b ", None]
    for n in names:
        assert scalar(con, "SELECT duplicate_name_key(?)", [n]) == duplicate_name_key(n)
    # lower() is the weaker key the SQL rules used to have
    assert scalar(con, "SELECT lower('Schloßstraße') = lower('SCHLOSSSTRASSE')") is False


# --- within 50 m ------------------------------------------------------------------------------------


def golden_table(con, records):
    run(
        con,
        "CREATE OR REPLACE TABLE golden (golden_id VARCHAR, city_code VARCHAR, name VARCHAR, lat DOUBLE, "
        "lon DOUBLE, licences VARCHAR[], sources VARCHAR[], n_records INTEGER)",
    )
    for r in records:
        licences = r.get("licences", ["CC0-1.0"])
        con.execute(
            "INSERT INTO golden VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [r["id"], r.get("city", "X"), r["name"], r["lat"], r["lon"], licences, ["wikidata"], 1],
        )


def pairs(con):
    return scalar(
        con,
        f"""SELECT count(*) FROM {with_name_key_sql("golden")} a JOIN {with_name_key_sql("golden")} b
            ON {same_name_nearby_sql("a", "b")} AND a.golden_id < b.golden_id""",
    )


def test_the_radius_holds_at_every_seed_latitude():
    """A pair 45 m apart east-west is a duplicate, and one 55 m apart is not, as far north as the seed goes
    (a fixed 0.0007 degree longitude window is under 50 m north of about 50 degrees)."""
    cities = load_cities()
    assert max(c.lat for c in cities) > 60  # the seed does reach latitudes where the old window failed
    con = connect()
    records = []
    for c in cities:
        records += [
            {"id": f"{c.code}-a", "city": c.code, "name": "Rathaus", "lat": c.lat, "lon": c.lon},
            {
                "id": f"{c.code}-b",
                "city": c.code,
                "name": "RATHAUS",
                "lat": c.lat,
                "lon": east(c.lat, c.lon, 45),
            },
            {"id": f"{c.code}-c", "city": c.code, "name": "Markt", "lat": c.lat, "lon": c.lon},
            {
                "id": f"{c.code}-d",
                "city": c.code,
                "name": "Markt",
                "lat": c.lat,
                "lon": east(c.lat, c.lon, 55),
            },
        ]
    golden_table(con, records)
    found = {
        r["golden_id"]
        for r in rows(
            con,
            f"""SELECT a.golden_id FROM {with_name_key_sql("golden")} a JOIN {with_name_key_sql("golden")} b
                ON {same_name_nearby_sql("a", "b")} AND a.golden_id < b.golden_id""",
        )
    }
    assert found == {f"{c.code}-a" for c in cities}
    for c in cities:  # the Python form of the rule agrees
        assert same_name_nearby("Rathaus", c.lat, c.lon, "RATHAUS", c.lat, east(c.lat, c.lon, 45))
        assert not same_name_nearby("Markt", c.lat, c.lon, "Markt", c.lat, east(c.lat, c.lon, 55))
        assert quality.longitude_window_deg(c.lat) >= east(c.lat, c.lon, 50) - c.lon - 1e-9


def test_same_name_in_another_city_or_another_name_nearby_is_not_a_duplicate():
    con = connect()
    golden_table(
        con,
        [
            {"id": "a", "city": "X", "name": "Lawson", "lat": 35.0, "lon": 139.0},
            {"id": "b", "city": "Y", "name": "Lawson", "lat": 35.0, "lon": 139.0},
            {"id": "c", "city": "X", "name": "FamilyMart", "lat": 35.0, "lon": 139.0},
        ],
    )
    assert pairs(con) == 0


@pytest.fixture()
def cctx(registry):
    return CheckContext(registry=registry, cities={}, countries={}, taxonomy=set())


def test_duplicate_golden_warns_on_any_and_fails_over_its_share(cctx):
    con = connect()
    clean = [
        {"id": f"g{i:04d}", "name": f"Place {i}", "lat": 60.17 + i / 100, "lon": 24.94} for i in range(400)
    ]
    golden_table(con, clean)
    assert check_duplicate_golden(con, cctx)[0].status == "pass"
    # one pair equal only under casefold, 40 m apart east-west at Helsinki's latitude: 1 of 402 warns
    pair = [
        {"id": "p1", "name": "Weiße Kirche", "lat": 60.0, "lon": 24.0},
        {"id": "p2", "name": "WEISSE KIRCHE", "lat": 60.0, "lon": east(60.0, 24.0, 40)},
    ]
    golden_table(con, clean + pair)
    assert check_duplicate_golden(con, cctx)[0].status == "warn"
    golden_table(con, clean[:20] + pair)  # 1 of 22 is over the 0.5% limit
    assert check_duplicate_golden(con, cctx)[0].status == "fail"


def test_hotel_duplicates_fail_on_one_pair():
    con = connect()
    run(con, "CREATE TABLE hotel (hotel_id VARCHAR, city_code VARCHAR, name VARCHAR, lat DOUBLE, lon DOUBLE)")
    run(
        con,
        "INSERT INTO hotel VALUES ('h1', 'TYO', 'Tokyu Stay', 35.66, 139.70), ('h2', 'TYO', 'Other', 35.66, 139.70)",
    )
    assert stay_checks.check_hotel_duplicates(con).status == "pass"
    run(con, "INSERT INTO hotel VALUES ('h3', 'TYO', 'TOKYU  STAY', 35.6601, 139.70)")  # 11 m north
    result = stay_checks.check_hotel_duplicates(con)
    assert result.status == "fail"
    assert [(e["a_id"], e["b_id"]) for e in result.data["examples"]] == [("h1", "h3")]


# --- shares, the country box ------------------------------------------------------------------------


def test_share_status():
    assert share_status(0, 1000, max_share=0.001, warn_on_any=True) == "pass"
    assert share_status(1, 1000, max_share=0.001, warn_on_any=True) == "warn"  # at the limit, not over it
    assert share_status(1, 1000, max_share=0.001) == "pass"
    assert share_status(2, 1000, max_share=0.001) == "fail"
    assert share_status(1, 1_000_000) == "fail"  # the bundle's rule: no tolerance
    assert share_status(0, 0) == "pass"
    assert share_status(1, 0, max_share=0.5) == "pass"  # nothing to take a share of


def test_the_country_box_is_the_same_in_sql_and_python():
    countries = load_countries()
    jp = countries["JP"]
    m = quality.COUNTRY_BBOX_MARGIN_DEG
    points = [
        (35.68, 139.76),  # Tokyo
        (39.90, 116.41),  # Beijing
        (jp.max_lat + m / 2, 139.76),  # inside the margin
        (jp.max_lat + m * 2, 139.76),  # past it
        (35.68, jp.min_lon - m * 2),
    ]
    con = connect()
    load_countries_table(con, countries)
    run(con, "CREATE TABLE pt (lat DOUBLE, lon DOUBLE)")
    con.executemany("INSERT INTO pt VALUES (?, ?)", [list(p) for p in points])
    sql_outside = {
        (r["lat"], r["lon"])
        for r in rows(
            con,
            f"SELECT p.lat, p.lon FROM pt p JOIN countries k ON k.iso = 'JP' WHERE {outside_country_box_sql('p', 'k')}",
        )
    }
    assert sql_outside == {p for p in points if not in_country_box(p[0], p[1], jp)}
    assert sql_outside == {points[1], points[3], points[4]}


# --- licences ---------------------------------------------------------------------------------------


def test_licence_parts():
    assert licence_parts("ODbL-1.0 AND  CC0-1.0 ") == {"ODbL-1.0", "CC0-1.0"}
    assert licence_parts("CC0-1.0") == {"CC0-1.0"}
    assert licence_parts(None) == licence_parts("  ") == set()
    assert (
        quality.licence_missing(" ")
        and quality.licence_missing(None)
        and not quality.licence_missing("CC0-1.0")
    )


def test_a_licence_must_be_listed_for_its_own_source(registry):
    own = registry.sources["osm"].licence
    other = next(
        lic
        for e in registry.sources.values()
        for lic in e.licence_ids()
        if lic not in registry.sources["osm"].licence_ids()
    )
    assert unregistered_licences(registry, [("osm", own)]) == (set(), set())
    # registered somewhere is not enough: it has to be registered for this source
    assert unregistered_licences(registry, [("osm", other)]) == (set(), {f"osm:{other}"})
    assert unregistered_licences(registry, [("osm", f"{own} AND GPL-3.0")]) == (set(), {"osm:GPL-3.0"})
    assert unregistered_licences(registry, [("mystery", "CC0-1.0")]) == ({"mystery"}, set())
    assert registry.sources["osm"].licence_ids() == licence_parts(own)


def test_golden_licences_must_be_registered(cctx):
    con = connect()
    golden_table(
        con, [{"id": "g1", "name": "A", "lat": 1.0, "lon": 1.0, "licences": ["CC0-1.0", "ODbL-1.0"]}]
    )
    assert check_golden_licences(con, cctx)[0].status == "pass"
    golden_table(con, [{"id": "g1", "name": "A", "lat": 1.0, "lon": 1.0, "licences": ["GPL-3.0"]}])
    assert check_golden_licences(con, cctx)[0].status == "fail"
    golden_table(con, [{"id": "g1", "name": "A", "lat": 1.0, "lon": 1.0, "licences": []}])
    assert check_golden_licences(con, cctx)[0].status == "fail"


# --- counts against the previous run ----------------------------------------------------------------


def test_count_status():
    assert count_status(100, 100) == ("pass", 0.0)
    assert count_status(140, 100)[0] == "pass"  # exactly the tolerance
    assert count_status(141, 100)[0] == "fail"
    assert count_status(59, 100)[0] == "fail"
    assert count_status(10, 40)[0] == "warn"  # both counts are small
    assert count_status(0, 0) == ("pass", 0.0)
    assert count_status(500, 0) == ("fail", 1.0)
    # the bundle's variant of the same rule: a move outside the tolerance only warns
    assert count_status(500, 1000, outside="warn", min_rows=0)[0] == "warn"


def test_counts_vs_previous():
    kw = {"prefix": "x", "group": "source", "what": "counts", "run": "run"}
    current = {"osm": {"TYO": 1000, "OSA": 10, "NEW": 5}, "wikidata": {"TYO": 500}}
    assert [r.status for r in counts_vs_previous(current, None, **kw)] == ["info"]
    base = {"run_date": "2026-10-01", "counts": {"osm": {"TYO": 1000, "OSA": 40}, "wikidata": {"TYO": 1000}}}
    got = {r.name: r for r in counts_vs_previous(current, base, **kw)}
    assert got["x.vs_previous"].status == "fail"
    assert got["x.vs_previous"].data["outside"] == [
        {"source": "wikidata", "city": "TYO", "previous": 1000, "current": 500, "change": -0.5}
    ]
    assert (
        "3 counts compared with the run of 2026-10-01" in got["x.vs_previous"].detail
    )  # NEW has no baseline
    assert got["x.small_cities"].status == "warn"
    same = {r.name: r.status for r in counts_vs_previous(base["counts"], base, **kw)}
    assert same == {"x.vs_previous": "pass"}


def test_latest_passed(tmp_path):
    for day, ok in (("2026-10-01", True), ("2026-10-08", False), ("2026-10-15", True)):
        write_json(tmp_path / f"{day}.json", {"run_date": day, "passed": ok})
    files = [(p.stem, p) for p in tmp_path.glob("*.json")] + [("2026-10-10", tmp_path / "missing.json")]
    assert (
        latest_passed(files, "2026-10-15")["run_date"] == "2026-10-01"
    )  # the 8th failed, the 15th is not earlier
    assert latest_passed(files, "2026-11-01")["run_date"] == "2026-10-15"
    assert latest_passed(files, "2026-10-01") is None
    nested = latest_passed(files, "2026-10-09", passed=lambda d: not d["passed"])
    assert nested["run_date"] == "2026-10-08"


# --- the runner -------------------------------------------------------------------------------------


def ok():
    return [CheckResult("a.ok", "pass", "fine"), CheckResult("a.note", "warn", "look at this")]


def boom():
    raise ZeroDivisionError("division by zero")


def test_a_crashing_check_is_a_failed_check_and_the_rest_still_run(tmp_path, caplog):
    report = CheckReport(
        tmp_path / "reports" / "checks.json", "2026-11-18", {"run_date": "2026-11-11"}, {"n": 1}
    )
    with caplog.at_level(logging.INFO, logger="test"):
        outcome = run_checks([ok, boom, named("later", partial(ok))], log=log, report=report)
    assert [(r.name, r.status) for r in outcome.results] == [
        ("a.ok", "pass"),
        ("a.note", "warn"),
        ("boom", "fail"),
        ("a.ok", "pass"),
        ("a.note", "warn"),
    ]
    assert not outcome.passed and outcome.failed() == ["boom"]
    assert "check crashed: division by zero" in outcome.results[2].detail
    written = read_json(report.path)
    assert list(written) == ["run_date", "passed", "baseline_run_date", "counts", "results"]
    assert written["passed"] is False and written["baseline_run_date"] == "2026-11-11"
    assert written["results"][2] == {
        "name": "boom",
        "status": "fail",
        "detail": "check crashed: division by zero",
        "data": {},
    }
    assert "[fail] boom: check crashed: division by zero" in caplog.text


def test_warnings_do_not_fail_a_run():
    outcome = run_checks([ok], log=log)
    assert outcome.passed and quality.verdict(outcome.results)


def test_a_crash_in_a_partial_is_named_after_its_function():
    outcome = run_checks([partial(boom)], log=log)
    assert outcome.failed() == ["boom"]


def test_the_stay_runner_turns_a_crash_into_a_failed_check(stay_out, registry, tmp_path, monkeypatch):
    out = tmp_path / "out"
    shutil.copytree(stay_out, out)

    def check_hotels(con, ctx):
        raise RuntimeError("hotel table is unreadable")

    monkeypatch.setattr(stay_checks, "check_hotels", check_hotels)
    passed, results = stay_checks.check(out, FIXTURE_DATE, registry=registry, baseline=None, verify_raw=False)
    assert not passed
    by_name = {r.name: r for r in results}
    assert by_name["check_hotels"].status == "fail"
    assert by_name["stay.airbnb.schema"].status == "pass"  # the other groups still ran
    report = read_json(stay_checks_file(out, FIXTURE_DATE))
    assert report["passed"] is False and "check_hotels" in {r["name"] for r in report["results"]}


def test_a_city_without_listings_fails_by_name_instead_of_dividing_by_zero(stay_out, registry, tmp_path):
    out = tmp_path / "out"
    shutil.copytree(stay_out, out)
    path = stay_stats_file(out, FIXTURE_DATE, "airbnb")
    stats = read_json(path)
    stats["per_city"]["OSA"] = {**{k: 0 for k in stats["per_city"]["SIN"]}, **{
        "snapshot": stats["per_city"]["SIN"]["snapshot"],
        "rate_date": stats["per_city"]["SIN"]["rate_date"],
        "cad_per_unit": stats["per_city"]["SIN"]["cad_per_unit"],
        "median_price_cad": None,
    }}  # fmt: skip
    write_json(path, stats)
    passed, results = stay_checks.check(out, FIXTURE_DATE, registry=registry, baseline=None, verify_raw=False)
    by_name = {r.name: r for r in results}
    assert not passed
    assert (
        by_name["stay.airbnb.non_empty"].status == "fail" and "OSA" in by_name["stay.airbnb.non_empty"].detail
    )
    assert "check_airbnb" not in by_name  # it did not crash
    assert by_name["stay.airbnb.coordinates"].status == "pass"  # the cities with listings are still judged
