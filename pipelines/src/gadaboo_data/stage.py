"""Stage: map each source's raw rows onto the common staged_place schema.

Per source: project the raw city files onto the common `pre` shape (the projections below), run the
staging chain (staging.py: one row per source id, drop closed places, assign the nearest Gadaboo city
within its radius, normalise names, map categories through the source's CSV), and write
staging/<date>/<source>.parquet plus a stats file.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import duckdb

from .cities import City, Country, load_cities, load_countries
from .duck import connect, run, scalar, sql_str
from .layout import (
    raw_dir,
    raw_root,
    raw_sources,
    stage_stats_file,
    staged_file,
    wikidata_qids_file,
    write_json,
)
from .raw_manifest import RawManifest, read_raw_manifest
from .registry import Registry, SourceEntry
from .schema import SIGNAL_FIELDS, SIGNALS_TYPE, STAGED_COLUMNS
from .settings import CONFIG_DIR
from .source_facts import PLACE_SOURCES
from .staging import NAME_LANG_TYPE, chain_counts, load_cities_table, run_chain, shared_columns
from .taxonomy import Category, CategoryMap, load_category_map, load_taxonomy, osm_relevant_tags

log = logging.getLogger(__name__)

SIGNAL_DEFAULTS: dict[str, str] = {name: f"NULL::{typ}" for name, typ in SIGNAL_FIELDS.items()}


def signals_sql(**exprs: str) -> str:
    """A signals struct with every field present; fields not given are NULL."""
    unknown = set(exprs) - set(SIGNAL_DEFAULTS)
    assert not unknown, f"unknown signals {unknown}"
    fields = {**SIGNAL_DEFAULTS, **exprs}
    packed = ", ".join(f"{k} := {v}" for k, v in fields.items())
    return f"struct_pack({packed})::{SIGNALS_TYPE}"


# Each source's raw columns projected onto one intermediate shape ("pre"). A value may be a function of
# the source's category map (OpenStreetMap builds its category key from the tags the map mentions).
OVERTURE_PRE = f"""
        SELECT
          id AS source_id,
          names."primary" AS name_raw,
          list_transform(
            list_filter(names.rules, lambda r: r.value IS NOT NULL AND r."language" IS NOT NULL
                                         AND coalesce(r.variant, '') <> 'short' AND r."between" IS NULL),
            lambda r: struct_pack("language" := r."language", value := r.value)
          ) AS names_by_lang,
          coalesce(taxonomy."primary", basic_category) AS category_primary,
          taxonomy.hierarchy AS category_hierarchy,
          (bbox.ymin + bbox.ymax) / 2 AS lat,
          (bbox.xmin + bbox.xmax) / 2 AS lon,
          addresses[1].country AS country,
          nullif(concat_ws(', ', addresses[1].freeform, addresses[1].locality, addresses[1].postcode), '')
            AS address,
          websites[1] AS website,
          phones[1] AS phone,
          NULL::VARCHAR AS opening_hours,
          NULL::VARCHAR AS wikidata_qid,
          {
    signals_sql(
        confidence="confidence",
        providers='''list_sort(list_distinct(list_transform(
              list_filter(sources, lambda s: s.dataset NOT IN ('Overture', 'Overture-signals')), lambda s: s.dataset)))''',
        brand_wikidata="brand.wikidata",
    )
} AS signals,
          nullif(array_to_string(list_sort(list_distinct(list_transform(
            list_filter(sources, lambda s: s.dataset NOT IN ('Overture', 'Overture-signals') AND s.license IS NOT NULL),
            lambda s: s.license))), ' AND '), '') AS licence,
          coalesce(operating_status = 'permanently_closed', false) AS closed,
          filename AS raw_file
        FROM raw
"""

FOURSQUARE_PRE = f"""
        SELECT
          fsq_place_id AS source_id,
          name AS name_raw,
          NULL::STRUCT("language" VARCHAR, value VARCHAR)[] AS names_by_lang,
          fsq_category_labels[1] AS category_primary,
          NULL::VARCHAR[] AS category_hierarchy,
          latitude::DOUBLE AS lat,
          longitude::DOUBLE AS lon,
          country,
          nullif(concat_ws(', ', address, locality, postcode), '') AS address,
          website,
          tel AS phone,
          NULL::VARCHAR AS opening_hours,
          NULL::VARCHAR AS wikidata_qid,
          {signals_sql(providers="['foursquare']")} AS signals,
          'Apache-2.0' AS licence,
          date_closed IS NOT NULL AS closed,
          filename AS raw_file
        FROM raw
"""


def osm_pre(cmap: CategoryMap) -> str:
    """OpenStreetMap: tags is a MAP. The category key lists the tags the category map mentions."""
    relevant = ", ".join(sql_str(t) for t in osm_relevant_tags(cmap.rules))
    return f"""
        SELECT
          osm_type || '/' || osm_id AS source_id,
          tags['name'] AS name_raw,
          list_transform(
            list_filter(map_keys(tags), lambda k: regexp_full_match(k, 'name:[a-z]{{2,3}}(-[A-Za-z]{{2,4}})?')),
            lambda k: struct_pack("language" := substr(k, 6), value := tags[k])
          ) AS names_by_lang,
          array_to_string(list_filter([{relevant}],
            lambda t: tags[split_part(t, '=', 1)] = split_part(t, '=', 2)), '|') AS category_primary,
          NULL::VARCHAR[] AS category_hierarchy,
          lat,
          lon,
          tags['addr:country'] AS country,
          coalesce(tags['addr:full'], nullif(concat_ws(', ',
            nullif(concat_ws(' ', tags['addr:housenumber'], tags['addr:street']), ''),
            tags['addr:city'], tags['addr:postcode']), '')) AS address,
          coalesce(tags['website'], tags['contact:website'], tags['url']) AS website,
          coalesce(tags['phone'], tags['contact:phone']) AS phone,
          tags['opening_hours'] AS opening_hours,
          CASE WHEN regexp_matches(split_part(coalesce(tags['wikidata'], ''), ';', 1), '^Q[1-9][0-9]*$')
               THEN split_part(tags['wikidata'], ';', 1) END AS wikidata_qid,
          {signals_sql(description="NULL::VARCHAR")} AS signals,
          'ODbL-1.0' AS licence,
          false AS closed,
          filename AS raw_file
        FROM raw
"""


def wikidata_pre(cmap: CategoryMap) -> str:
    """Wikidata: the item's classes joined with | are its category key; labels become name variants."""
    return f"""
        SELECT
          qid AS source_id,
          coalesce(label_en, label_local) AS name_raw,
          list_filter([
            struct_pack("language" := 'en', value := label_en),
            struct_pack("language" := 'local', value := label_local)], lambda r: r.value IS NOT NULL)
            AS names_by_lang,
          array_to_string(class_qids, '|') AS category_primary,
          NULL::VARCHAR[] AS category_hierarchy,
          lat,
          lon,
          NULL::VARCHAR AS country,
          NULL::VARCHAR AS address,
          website,
          NULL::VARCHAR AS phone,
          NULL::VARCHAR AS opening_hours,
          qid AS wikidata_qid,
          {
        signals_sql(
            wikidata_sitelinks="sitelinks",
            description="description",
            description_licence="CASE WHEN description IS NOT NULL THEN 'CC0-1.0' END",
            wikipedia_url="wikipedia_url",
        )
    } AS signals,
          'CC0-1.0' AS licence,
          false AS closed,
          filename AS raw_file
        FROM raw
"""


def wikivoyage_pre(cmap: CategoryMap) -> str:
    """Wikivoyage: the listing type is the category key; `alt` in a non-Latin script is the local name."""
    return f"""
        SELECT
          source_id,
          name AS name_raw,
          CASE WHEN alt IS NOT NULL AND NOT is_latin(alt)
               THEN [struct_pack("language" := 'local', value := alt)]
               ELSE []::{NAME_LANG_TYPE} END AS names_by_lang,
          listing_type AS category_primary,
          NULL::VARCHAR[] AS category_hierarchy,
          lat,
          lon,
          NULL::VARCHAR AS country,
          address,
          url AS website,
          phone,
          hours AS opening_hours,
          wikidata AS wikidata_qid,
          {
        signals_sql(
            wikivoyage_listed="true",
            description="content",
            description_licence="CASE WHEN content IS NOT NULL THEN 'CC-BY-SA-4.0' END",
            wikipedia_url='''CASE WHEN wikipedia IS NOT NULL AND NOT contains(wikipedia, ':')
                 THEN 'https://en.wikipedia.org/wiki/' || replace(wikipedia, ' ', '_') END''',
        )
    } AS signals,
          'CC-BY-SA-4.0' AS licence,
          false AS closed,
          filename AS raw_file
        FROM raw
"""


PRE_SQL: dict[str, str | Callable[[CategoryMap], str]] = {
    "overture": OVERTURE_PRE,
    "foursquare": FOURSQUARE_PRE,
    "osm": osm_pre,
    "wikidata": wikidata_pre,
    "wikivoyage": wikivoyage_pre,
}
assert tuple(PRE_SQL) == PLACE_SOURCES, "every place source needs a projection"


def pre_sql(source: str, cmap: CategoryMap) -> str:
    sql = PRE_SQL[source]
    return sql(cmap) if callable(sql) else sql


@dataclass
class StageContext:
    cities: list[City]
    countries: dict[str, Country]
    taxonomy: dict[str, Category]
    config_dir: Path = CONFIG_DIR

    @classmethod
    def load(cls, config_dir: Path = CONFIG_DIR) -> StageContext:
        return cls(
            load_cities(config_dir=config_dir),
            load_countries(config_dir),
            load_taxonomy(config_dir),
            config_dir,
        )


def stage_source(out: Path, date: str, source: str, entry: SourceEntry, ctx: StageContext) -> dict[str, Any]:
    directory = raw_dir(out, source, date)
    meta = read_raw_manifest(out, source, date)
    extracted = meta.cities()
    raw_glob = (directory / "*.parquet").as_posix()
    cmap = load_category_map(source, ctx.taxonomy, ctx.config_dir)

    con = connect()
    load_cities_table(con, ctx.cities, ctx.countries)
    run(
        con,
        f"CREATE VIEW raw AS SELECT * FROM read_parquet({sql_str(raw_glob)}, filename = true, union_by_name = true)",
    )
    run(con, f"CREATE TABLE pre AS {pre_sql(source, cmap)}")
    # A place needs a Gadaboo category to be shown: a category with no rule is dropped and reported.
    run_chain(
        con,
        manifest=meta,
        classifier=cmap.resolve,
        columns=_final_exprs(source, date, entry, meta),
        types=STAGED_COLUMNS,
        unmapped="drop",
    )
    target = staged_file(out, date, source)
    target.parent.mkdir(parents=True, exist_ok=True)
    run(
        con,
        f"COPY (SELECT * FROM staged ORDER BY city_code, source_id) TO {sql_str(target.as_posix())} "
        "(FORMAT parquet, COMPRESSION zstd)",
    )

    if source == "wikidata":
        # Every fetched item, including those whose class has no category: the match stage uses it to
        # attach sitelink counts to places that only name the QID (OpenStreetMap, Wikivoyage).
        aux = wikidata_qids_file(out, date)
        aux.parent.mkdir(parents=True, exist_ok=True)
        run(
            con,
            f"""COPY (SELECT source_id AS qid, signals.wikidata_sitelinks AS sitelinks,
                       signals.wikipedia_url AS wikipedia_url, name_raw AS label, lat, lon
                FROM uniq ORDER BY qid) TO {sql_str(aux.as_posix())} (FORMAT parquet, COMPRESSION zstd)""",
        )
    stats = _stats(con, source, date, meta, extracted)
    write_json(stage_stats_file(out, date, source), stats)
    con.close()
    log.info(
        "%s: %s raw rows, %s staged, unmapped share %.1f%%",
        source,
        f"{stats['raw_rows']:,}",
        f"{stats['staged_rows']:,}",
        100 * stats["unmapped_share"],
    )
    return stats


def _final_exprs(source: str, date: str, entry: SourceEntry, meta: RawManifest) -> dict[str, str]:
    """The staged_place columns: the chain's shared ones plus what only places carry."""
    shared = shared_columns(source, date, entry, meta)
    own = {"opening_hours": "p.opening_hours", "wikidata_qid": "p.wikidata_qid", "signals": "p.signals"}
    return {col: own[col] if col in own else shared[col] for col in STAGED_COLUMNS}


def _stats(
    con: duckdb.DuckDBPyConnection, source: str, date: str, meta: RawManifest, extracted: list[str]
) -> dict[str, Any]:
    counts = chain_counts(con)
    located = counts["located"]
    other_city = scalar(
        con,
        "SELECT count(*) FROM assigned WHERE country_ok AND city_code NOT IN (SELECT unnest(?))",
        [extracted],
    )
    no_name = scalar(con, "SELECT count(*) FROM categorised WHERE name IS NULL")
    by_status = dict(run(con, "SELECT status, count(*) FROM categorised GROUP BY status"))
    file_rows = {name: f.rows for name, f in meta.files.items() if f.rows is not None}
    per_city = {
        code: {"raw_rows": file_rows.get(f"{code}.parquet", 0), "staged_rows": 0} for code in extracted
    }
    for code, n in run(con, "SELECT city_code, count(*) FROM staged GROUP BY city_code"):
        per_city[code]["staged_rows"] = n
    unmapped_top = [
        {"category_source": cat, "rows": n}
        for cat, n in run(
            con,
            """SELECT coalesce(category_primary, '(none)'), count(*) n FROM categorised
               WHERE status = 'unmapped' GROUP BY 1 ORDER BY n DESC, 1 LIMIT 25""",
        )
    ]
    by_category = dict(run(con, "SELECT category, count(*) FROM staged GROUP BY 1 ORDER BY 1"))
    categorised = located or 1
    return {
        "source": source,
        "run_date": date,
        "version": meta.version,
        "licence": meta.licence,
        "fetched_at": meta.fetched_at,
        "cities": extracted,
        "raw_rows": counts["raw_rows"],
        "unique_rows": counts["unique_rows"],
        "duplicate_rows": counts["duplicate_rows"],
        "closed": counts["closed"],
        "no_city": counts["no_city"],
        "country_mismatch": counts["country_mismatch"],
        "other_city": other_city,
        "located": located,
        "excluded": by_status.get("excluded", 0),
        "unmapped": by_status.get("unmapped", 0),
        "uncategorised": by_status.get("uncategorised", 0),
        "no_name": no_name,
        "staged_rows": counts["staged_rows"],
        "excluded_share": round(by_status.get("excluded", 0) / categorised, 4),
        "unmapped_share": round(by_status.get("unmapped", 0) / categorised, 4),
        "uncategorised_share": round(by_status.get("uncategorised", 0) / categorised, 4),
        "by_category": by_category,
        "unmapped_top": unmapped_top,
        "per_city": per_city,
    }


def stage(
    out: Path,
    date: str,
    *,
    registry: Registry,
    sources: list[str] | None = None,
    ctx: StageContext | None = None,
    allow_disabled: bool = False,
) -> dict[str, dict[str, Any]]:
    ctx = ctx or StageContext.load()
    available = raw_sources(out, date)
    chosen = sources or [s for s in available if s in PRE_SQL]
    missing = [s for s in chosen if s not in available]
    if missing:
        raise FileNotFoundError(f"No raw data for {missing} on {date} under {raw_root(out)}")
    if not chosen:
        raise FileNotFoundError(f"No raw data for {date} under {raw_root(out)}; run extract first")
    results = {}
    for source in chosen:
        if source not in PRE_SQL:
            raise ValueError(f"No staging rules for source '{source}'")
        entry = registry.require(source, allow_disabled=allow_disabled)
        results[source] = stage_source(out, date, source, entry, ctx)
    return results
