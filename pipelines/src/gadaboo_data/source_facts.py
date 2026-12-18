"""What the pipeline knows about each source, in one place.

`sources.yaml` (registry.py) holds the legal facts: licence, attribution, terms. This module holds the
facts the code branches on: which sources carry places and which carry lodging, the style of each
source's category mapping, the name a source is shown under, and which source wins when records of one
place disagree. The stages read them from here; a source's own SQL projection stays with the stage that
runs it (stage.py for places, stay/hotels.py for lodging) and its download with its extractor.

Adding a source: an entry in sources.yaml, an extractor, an entry in SOURCES below with its place in the
precedence lists, a projection, and a category CSV.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

MapStyle = Literal["label", "path", "tags", "exact"]


@dataclass(frozen=True)
class SourceFacts:
    key: str
    label: str  # how the source is named to a reader (the enrichment prompt)
    place_style: MapStyle | None = None  # style of category_map_<key>.csv; None: carries no places
    lodging_style: MapStyle | None = None  # style of its rules in lodging_kinds.csv; None: no lodging
    stay_extract: bool = False  # downloaded by `stay-extract` (the places extract does not fetch it)


SOURCES: dict[str, SourceFacts] = {
    s.key: s
    for s in (
        SourceFacts("overture", "Overture Maps", place_style="label", lodging_style="label"),
        SourceFacts("foursquare", "Foursquare", place_style="path", lodging_style="path"),
        SourceFacts("osm", "OpenStreetMap", place_style="tags"),
        SourceFacts("wikidata", "Wikidata", place_style="exact"),
        SourceFacts("wikivoyage", "Wikivoyage", place_style="exact"),
        SourceFacts("osm_lodging", "OpenStreetMap", lodging_style="label", stay_extract=True),
        SourceFacts("insideairbnb", "Inside Airbnb", stay_extract=True),
    )
}

PLACE_SOURCES: tuple[str, ...] = tuple(k for k, s in SOURCES.items() if s.place_style)
HOTEL_SOURCES: tuple[str, ...] = ("overture", "foursquare", "osm_lodging")
STAY_EXTRACT_SOURCES: tuple[str, ...] = ("insideairbnb", "osm_lodging")

# Which source wins when two records of one place disagree, and which a place's stable id is built
# from (best first): names from Wikidata/Wikivoyage, then the map sources.
SOURCE_PRIORITY: tuple[str, ...] = ("wikidata", "wikivoyage", "osm", "overture", "foursquare")

# Field-level precedence for golden places (best first, the first record with a value wins). The hotel
# merge has one order for every field, set in config/stay_score.yaml (hotels.source_precedence).
FIELD_PRECEDENCE: dict[str, list[str]] = {
    "name": ["wikidata", "wikivoyage", "osm", "overture", "foursquare"],
    "name_en": ["wikidata", "wikivoyage", "osm", "overture", "foursquare"],
    "name_local": ["wikidata", "osm", "overture", "foursquare", "wikivoyage"],
    "coords": ["osm", "overture", "foursquare", "wikidata", "wikivoyage"],
    "website": ["overture", "wikidata", "osm", "foursquare", "wikivoyage"],
    "phone": ["overture", "osm", "foursquare", "wikivoyage", "wikidata"],
    "address": ["overture", "osm", "foursquare", "wikivoyage", "wikidata"],
    "opening_hours": ["osm", "wikivoyage", "overture", "foursquare", "wikidata"],
    "category": ["osm", "wikidata", "overture", "foursquare", "wikivoyage"],
    "description": ["wikivoyage", "wikidata", "osm", "overture", "foursquare"],
    "wikidata_qid": ["osm", "wikivoyage", "wikidata", "overture", "foursquare"],
    "wikipedia_url": ["wikidata", "wikivoyage", "osm", "overture", "foursquare"],
}

assert set(HOTEL_SOURCES) == {k for k, s in SOURCES.items() if s.lodging_style}
assert set(STAY_EXTRACT_SOURCES) == {k for k, s in SOURCES.items() if s.stay_extract}
assert set(SOURCE_PRIORITY) == set(PLACE_SOURCES)
assert all(sorted(order) == sorted(PLACE_SOURCES) for order in FIELD_PRECEDENCE.values())


def source_label(source: str) -> str:
    facts = SOURCES.get(source)
    return facts.label if facts else source
