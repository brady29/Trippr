"""Wikivoyage in its own words (spec feature 10): the See, Eat and Get around sections of each city's article.

Reads the same English dump the listings extractor downloads (it never downloads anything itself) and writes one
small JSON file the API serves as it is (seed/wikivoyage-sections.json by default). The text is Wikivoyage's,
CC BY-SA 4.0: it is kept as written, with only the wiki markup taken out, and every city carries its article's
link so the app can credit it. Listings become their name and description; images, references and other
templates are dropped. A section longer than the limits is cut at a block boundary and marked `truncated`, so the
app can point to the rest on Wikivoyage.

The file's shape is the models below (`WikivoyageSectionsFile`). contract.py exports them with the bundle's, and
packages/contracts/test/pipeline-contract.test.ts holds `wikivoyageSectionsFileSchema` (packages/contracts/src/guide.ts)
to them.
"""

from __future__ import annotations

import json
import re
import urllib.parse
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field, WithJsonSchema

from ..cities import City
from ..layout import wikivoyage_downloads_dir
from . import wikivoyage as wv

SECTIONS: dict[str, str] = {"see": "See", "eat": "Eat", "get_around": "Get around"}
"""Section key -> the article heading it comes from (level 2, `== See ==`)."""

LICENCE = "CC BY-SA 4.0"
LICENCE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
ARTICLE_BASE = "https://en.wikivoyage.org/wiki/"
MAX_BLOCKS = 40
MAX_CHARS = 6000


# --- the file's format ------------------------------------------------------------------------------------


def _absolute_url(value: str) -> str:
    """What zod's `.url()` accepts, and stricter: an absolute http(s) URL."""
    parts = urllib.parse.urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError(f"not an absolute http(s) URL: {value!r}")
    return value


#: A link, kept exactly as written (pydantic's URL types would normalise it). Exported as `format: uri`.
Url = Annotated[str, AfterValidator(_absolute_url), WithJsonSchema({"type": "string", "format": "uri"})]


class _Model(BaseModel):
    """Unknown keys are ignored, as the API's plain zod objects ignore them. Every field is required, so a
    misspelt key is still caught: the field it was meant for is missing."""


class WikivoyageHeading(_Model):
    kind: Literal["heading"]
    text: str


class WikivoyageText(_Model):
    kind: Literal["text"]
    text: str


class WikivoyageItem(_Model):
    """A listing or a bullet: its name (listings) and its text, as written."""

    kind: Literal["item"]
    name: str | None
    text: str


WikivoyageBlock = Annotated[WikivoyageHeading | WikivoyageText | WikivoyageItem, Field(discriminator="kind")]


class WikivoyageSection(_Model):
    key: Literal["see", "eat", "get_around"]
    title: str
    blocks: list[WikivoyageBlock]
    #: More of the section is on Wikivoyage than was kept.
    truncated: bool


class WikivoyageCity(_Model):
    article: str
    url: Url
    revision: str | None
    sections: list[WikivoyageSection]


class WikivoyageSectionsFile(_Model):
    """The whole file (seed/wikivoyage-sections.json)."""

    source: Literal["wikivoyage"]
    licence: str
    licence_url: Url
    dump_date: str
    generated_at: str
    cities: dict[str, WikivoyageCity]


# --- reading the dump ---------------------------------------------------------------------------------------

_HEADING = re.compile(r"^(={2,6})\s*(.*?)\s*\1\s*$")
_FILE_LINK = re.compile(r"\[\[(?:File|Image):(?:[^\[\]]|\[\[[^\]]*\]\])*\]\]", re.I)
_TABLE = re.compile(r"\{\|.*?\|\}", re.S)
_MARK = "\x00{}\x00"
_MARK_RE = re.compile(r"\x00(\d+)\x00")


def split_sections(text: str) -> dict[str, str]:
    """The wikitext under each level-2 heading we keep, by section key (until the next level-2 heading)."""
    wanted = {title.lower(): key for key, title in SECTIONS.items()}
    found: dict[str, list[str]] = {}
    current: str | None = None
    for line in text.splitlines():
        heading = _HEADING.match(line.strip())
        if heading and len(heading.group(1)) == 2:
            current = wanted.get((wv.clean_text(heading.group(2)) or "").lower())
            if current is not None and current in found:
                current = None  # a repeated heading: keep the first
            elif current is not None:
                found[current] = []
            continue
        if current is not None:
            found[current].append(line)
    return {key: "\n".join(lines) for key, lines in found.items()}


def _protect_listings(text: str) -> tuple[str, list[dict[str, str | None]]]:
    """Listing templates swapped for markers (they span lines); every other template removed."""
    listings: list[dict[str, str | None]] = []
    out: list[str] = []
    at = 0
    for template in wv.iter_templates(text):
        start = text.index(template, at)
        out.append(text[at:start])
        parsed = wv.parse_listing(template)
        if parsed:
            fields = wv.normalise_fields(parsed[1])
            if fields["name"] or fields["content"]:
                listings.append({"name": fields["name"], "text": fields["content"] or ""})
                out.append(_MARK.format(len(listings) - 1))
        at = start + len(template)
    out.append(text[at:])
    return "".join(out), listings


def section_blocks(wikitext: str) -> tuple[list[dict[str, Any]], bool]:
    """(blocks, truncated) for one section: sub-headings, paragraphs and list items, as written."""
    text = _TABLE.sub("", _FILE_LINK.sub("", wikitext))
    text, listings = _protect_listings(text)
    blocks: list[dict[str, Any]] = []
    para: list[str] = []

    def flush() -> None:
        if para:
            joined = wv.clean_text(" ".join(para))
            if joined:
                blocks.append({"kind": "text", "text": joined})
            para.clear()

    def item_from(line: str) -> dict[str, Any] | None:
        marker = _MARK_RE.search(line)
        if marker:
            listing = listings[int(marker.group(1))]
            rest = wv.clean_text(_MARK_RE.sub("", line))
            body = " ".join(x for x in (listing["text"], rest) if x)
            return {"kind": "item", "name": listing["name"], "text": body}
        cleaned = wv.clean_text(line)
        return {"kind": "item", "name": None, "text": cleaned} if cleaned else None

    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            flush()
            continue
        heading = _HEADING.match(line)
        if heading:
            flush()
            title = wv.clean_text(heading.group(2))
            if title:
                blocks.append({"kind": "heading", "text": title})
            continue
        if line[0] in "*#:;":
            flush()
            item = item_from(line.lstrip("*#:; "))
            if item:
                blocks.append(item)
            continue
        if _MARK_RE.search(line):
            flush()
            item = item_from(line)
            if item:
                blocks.append(item)
            continue
        para.append(line)
    flush()

    # A heading with nothing under it (the next heading or the end follows) says nothing.
    blocks = [
        b
        for i, b in enumerate(blocks)
        if b["kind"] != "heading" or (i + 1 < len(blocks) and blocks[i + 1]["kind"] != "heading")
    ]
    kept: list[dict[str, Any]] = []
    size = 0
    for block in blocks:
        size += len(block.get("text") or "") + len(block.get("name") or "")
        if len(kept) >= MAX_BLOCKS or (kept and size > MAX_CHARS):
            while kept and kept[-1]["kind"] == "heading":
                kept.pop()
            return kept, True
        kept.append(block)
    return kept, False


def city_sections(text: str) -> list[dict[str, Any]]:
    """The kept sections of one article, in the app's order, leaving out empty ones."""
    raw = split_sections(text)
    out = []
    for key, title in SECTIONS.items():
        if key not in raw:
            continue
        blocks, truncated = section_blocks(raw[key])
        if blocks:
            out.append({"key": key, "title": title, "blocks": blocks, "truncated": truncated})
    return out


def article_url(title: str) -> str:
    return ARTICLE_BASE + urllib.parse.quote(title.replace(" ", "_"), safe="/_(),'")


def extract_sections(cities: list[City], dump: Path, *, dump_date: str) -> dict[str, Any]:
    """Every city's sections from a local dump, as the file holds them (checked against WikivoyageSectionsFile).
    A city's own article (not its districts) is the one used; when several titles stand for a city, the one that
    is exactly its name wins."""
    keys = wv.city_keys(cities)
    names = {c.code: c.name.lower() for c in cities}
    chosen: dict[str, tuple[bool, str, str | None, list[dict[str, Any]]]] = {}
    for _page_id, title, revision, text in wv.iter_pages(dump):
        if "/" in title:
            continue
        code = keys.get(title.strip().lower())
        if code is None:
            continue
        exact = title.strip().lower() == names[code]
        if code in chosen and (chosen[code][0] or not exact):
            continue
        sections = city_sections(text)
        if sections:
            chosen[code] = (exact, title, revision, sections)
    data = {
        "source": "wikivoyage",
        "licence": LICENCE,
        "licence_url": LICENCE_URL,
        "dump_date": dump_date,
        "generated_at": datetime.now(UTC).replace(microsecond=0).isoformat(),
        "cities": {
            code: {"article": title, "url": article_url(title), "revision": revision, "sections": sections}
            for code, (_exact, title, revision, sections) in sorted(chosen.items())
        },
    }
    return WikivoyageSectionsFile.model_validate(data).model_dump(mode="json")


def latest_dump(out: Path) -> tuple[Path, str] | None:
    """The newest dump `extract --source wikivoyage` downloaded, and its date folder."""
    folder = wikivoyage_downloads_dir(out)
    found = sorted(p for p in folder.glob(f"*/{wv.DUMP_FILE}") if p.is_file()) if folder.is_dir() else []
    return (found[-1], found[-1].parent.name) if found else None


def write_sections(data: dict[str, Any], path: Path) -> None:
    data = WikivoyageSectionsFile.model_validate(data).model_dump(mode="json")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
