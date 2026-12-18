import bz2
import json
from pathlib import Path
from xml.sax.saxutils import escape

import pytest
from pydantic import ValidationError

from gadaboo_data import cli
from gadaboo_data.cities import load_cities, select_cities
from gadaboo_data.extract import wikivoyage_sections as ws

FIXTURE = Path(__file__).parent / "fixtures" / "wikivoyage" / "osaka.wiki"


def page_xml(page_id, title, text, ns=0):
    return (
        f"<page><title>{title}</title><ns>{ns}</ns><id>{page_id}</id>"
        f"<revision><timestamp>2026-10-01T00:00:00Z</timestamp><text>{escape(text)}</text></revision></page>"
    )


def write_dump(path: Path, pages: list[str]) -> Path:
    xml = '<mediawiki xmlns="http://www.mediawiki.org/xml/export-0.11/">' + "".join(pages) + "</mediawiki>"
    path.write_bytes(bz2.compress(xml.encode()))
    return path


def test_only_see_eat_and_get_around_are_kept_in_the_apps_order():
    sections = ws.city_sections(FIXTURE.read_text(encoding="utf-8"))
    assert [s["key"] for s in sections] == ["see", "eat", "get_around"]
    assert [s["title"] for s in sections] == ["See", "Eat", "Get around"]
    assert all(s["truncated"] is False for s in sections)


def test_text_is_kept_as_written_without_the_markup():
    by_key = {s["key"]: s["blocks"] for s in ws.city_sections(FIXTURE.read_text(encoding="utf-8"))}
    assert by_key["get_around"] == [
        {"kind": "text", "text": "The metro reaches most sights. Buy an ICOCA card."},
        {"kind": "item", "name": None, "text": "Taxis wait outside the stations."},
    ]
    assert by_key["see"] == [
        {"kind": "heading", "text": "Castles"},
        {"kind": "item", "name": "Osaka Castle", "text": "A rebuilt castle with a museum inside."},
        {"kind": "item", "name": "Castle Park", "text": "Free to walk around."},
    ]
    assert by_key["eat"] == [
        {"kind": "text", "text": "Street food is the thing."},
        {"kind": "item", "name": "Takoyaki stall", "text": "Octopus balls, best hot."},
    ]


def test_long_sections_are_cut_at_a_block_and_marked():
    text = "\n".join(f"* Item number {i} with some words." for i in range(ws.MAX_BLOCKS + 5))
    blocks, truncated = ws.section_blocks(text)
    assert truncated and len(blocks) == ws.MAX_BLOCKS
    long = "\n\n".join("x" * 1000 for _ in range(10))
    blocks, truncated = ws.section_blocks(long)
    assert truncated and sum(len(b["text"]) for b in blocks) <= ws.MAX_CHARS
    assert ws.section_blocks("Short.") == ([{"kind": "text", "text": "Short."}], False)


def test_the_file_takes_each_citys_own_article_from_the_dump(tmp_path):
    article = FIXTURE.read_text(encoding="utf-8")
    dump = write_dump(
        tmp_path / "dump.xml.bz2",
        [
            page_xml(1, "Osaka/Kita", "== See ==\nA district: not used."),
            page_xml(2, "Osaka", article),
            page_xml(3, "Talk:Tokyo", "== See ==\nA talk page.", ns=1),
            page_xml(4, "Tokyo", "== Understand ==\nNo kept sections."),
        ],
    )
    data = ws.extract_sections(select_cities(load_cities(), "TYO,OSA"), dump, dump_date="20261201")
    assert data["source"] == "wikivoyage"
    assert data["licence"] == "CC BY-SA 4.0" and data["licence_url"].startswith(
        "https://creativecommons.org/"
    )
    assert list(data["cities"]) == ["OSA"]
    osaka = data["cities"]["OSA"]
    assert osaka["article"] == "Osaka" and osaka["url"] == "https://en.wikivoyage.org/wiki/Osaka"
    assert osaka["revision"] == "2026-10-01T00:00:00Z"
    assert [s["key"] for s in osaka["sections"]] == ["see", "eat", "get_around"]


def test_the_command_reads_a_local_dump_and_never_downloads(tmp_path, monkeypatch):
    out = tmp_path / "out"
    target = tmp_path / "sections.json"
    # Nothing downloaded yet: the command says what to run instead of fetching.
    assert (
        cli.main(["--out", str(out), "wikivoyage-sections", "--cities", "OSA", "--out-file", str(target)])
        == 2
    )
    folder = out / "downloads" / "wikivoyage" / "20261201"
    folder.mkdir(parents=True)
    write_dump(folder / ws.wv.DUMP_FILE, [page_xml(2, "Osaka", FIXTURE.read_text(encoding="utf-8"))])
    assert (
        cli.main(["--out", str(out), "wikivoyage-sections", "--cities", "OSA", "--out-file", str(target)])
        == 0
    )
    data = json.loads(target.read_text(encoding="utf-8"))
    assert data["dump_date"] == "20261201" and list(data["cities"]) == ["OSA"]


def test_the_file_is_checked_against_its_model(tmp_path):
    """The file's format is WikivoyageSectionsFile (exported to contract.json for the API's zod schema): what
    does not fit it is never written."""
    good = {
        "source": "wikivoyage", "licence": ws.LICENCE, "licence_url": ws.LICENCE_URL, "dump_date": "20261201",
        "generated_at": "2026-12-01T00:00:00+00:00",
        "cities": {"OSA": {"article": "Osaka", "url": ws.article_url("Osaka"), "revision": None, "sections": [
            {"key": "see", "title": "See", "truncated": False, "blocks": [
                {"kind": "heading", "text": "Temples"}, {"kind": "text", "text": "Many."},
                {"kind": "item", "name": None, "text": "One."}]}]}},
    }  # fmt: skip
    target = tmp_path / "sections.json"
    ws.write_sections(good, target)
    assert json.loads(target.read_text(encoding="utf-8")) == good  # the format on the wire is unchanged
    for bad in (
        {"licence_url": "creativecommons.org/licenses/by-sa/4.0/"},
        {"source": "wikipedia"},
        {"cities": {"OSA": {**good["cities"]["OSA"], "url": "/wiki/Osaka"}}},
        {"cities": {"OSA": {**good["cities"]["OSA"], "sections": [
            {"key": "see", "title": "See", "truncated": False, "blocks": [{"kind": "item", "text": "No name."}]}]}}},
        {"cities": {"OSA": {**good["cities"]["OSA"], "sections": [
            {"key": "see", "title": "See", "truncated": False, "blocks": [{"kind": "image", "text": "x"}]}]}}},
    ):  # fmt: skip
        with pytest.raises(ValidationError):
            ws.write_sections({**good, **bad}, target)
