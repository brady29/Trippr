"""picks-verify: finding a pick in Overture, offline (a fake reader stands in for S3)."""

from __future__ import annotations

import json
from pathlib import Path

from gadaboo_data.picks_verify import Candidate, apply_match, best_match, pick_names, verify_file

BELEM = {
    "id": "pick-lis-belem-tower",
    "title": "Belém Tower",
    "nameLocal": "Torre de Belém",
    "category": "historic_site",
    "mapsQuery": "Torre de Belém, Lisbon",
    "lat": 38.692,
    "lon": -9.214,
}


def cand(id_: str, name: str, lat: float, lon: float, confidence: float = 0.9) -> Candidate:
    return Candidate(id=id_, names=(name,), lat=lat, lon=lon, confidence=confidence, category=None)


def test_names_come_from_the_title_local_name_and_maps_query():
    assert pick_names(BELEM) == ["Belém Tower", "Torre de Belém"]
    assert pick_names({"title": "Sensō-ji", "mapsQuery": "Senso-ji Temple, Tokyo"}) == [
        "Sensō-ji",
        "Senso-ji Temple",
    ]


def test_finds_the_place_by_its_local_name_nearby():
    found = best_match(
        BELEM,
        [
            cand("ov-cafe", "Café Belém", 38.6921, -9.2141),
            cand("ov-tower", "Torre de Belém", 38.6916, -9.2160),
        ],
    )
    assert found is not None
    assert found.candidate.id == "ov-tower"
    assert found.similarity == 1.0
    assert 100 < found.distance_m < 250


def test_a_similar_name_too_far_away_is_not_a_match():
    assert best_match(BELEM, [cand("ov-far", "Torre de Belém", 38.75, -9.10)]) is None


def test_a_different_place_next_door_is_not_a_match():
    assert best_match(BELEM, [cand("ov-mon", "Mosteiro dos Jerónimos", 38.6979, -9.2068)]) is None


def test_a_day_trip_is_searched_further_out():
    trip = {**BELEM, "dayTrip": True}
    far = cand("ov-tower", "Torre de Belém", 38.692 + 0.03, -9.214)  # about 3.3 km north
    assert best_match(BELEM, [far]) is None
    assert best_match(trip, [far]) is not None


def test_apply_takes_overtures_pin_or_marks_it_not_found():
    m = best_match(BELEM, [cand("ov-tower", "Torre de Belém", 38.69162, -9.21602)])
    out = apply_match(BELEM, m, "2026-12-16.0")
    assert (out["lat"], out["lon"]) == (38.69162, -9.21602)
    assert out["verified"]["id"] == "ov-tower"
    assert out["verified"]["release"] == "2026-12-16.0"
    assert apply_match(BELEM, None, "r")["verified"] is None


def test_verify_file_writes_back_and_remembers_the_authors_pin(tmp_path: Path):
    (tmp_path / "picks").mkdir()
    path = tmp_path / "picks" / "LIS.json"
    other = {
        **BELEM,
        "id": "pick-lis-nowhere",
        "title": "Nowhere Café",
        "nameLocal": "Nada",
        "mapsQuery": "Nowhere",
    }
    path.write_text(json.dumps({"city": "LIS", "writtenOn": "2026-12-19", "picks": [BELEM, other]}))
    boxes_seen = []

    def read(boxes):
        boxes_seen.append(boxes)
        return [cand("ov-tower", "Torre de Belém", 38.69162, -9.21602)]

    result = verify_file(path, read, "rel")
    assert result["verified"] == 1
    assert [m["id"] for m in result["missed"]] == ["pick-lis-nowhere"]
    doc = json.loads(path.read_text())
    assert doc["picks"][0]["verified"]["authorLat"] == 38.692
    assert doc["picks"][1]["verified"] is None
    # Run again: the search goes around the author's pin, not Overture's, and the answer is the same.
    verify_file(path, read, "rel")
    assert json.loads(path.read_text()) == doc
    assert len(boxes_seen) == 2


def test_suggests_the_closest_names_further_out_for_a_pick_not_found():
    from gadaboo_data.picks_verify import suggestions

    far = cand("ov-tower", "Torre de Belém", 38.692 + 0.05, -9.214)  # about 5.6 km away
    noise = cand("ov-x", "Pastelaria", 38.70, -9.20)
    out = suggestions(BELEM, [noise, far])
    assert [s["id"] for s in out] == ["ov-tower"]
    assert 5000 < out[0]["distanceM"] < 6000
