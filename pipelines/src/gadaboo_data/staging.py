"""The staging chain: raw rows in, located, named, classified rows out.

Places (stage.py) and hotels (stay/hotels.py) both stage a source through these steps, in this order.
A source supplies only what is its own: a projection of its raw rows onto the `pre` table, and a
category mapping.

  pre          the source's rows in the common shape (PRE_COLUMNS, plus any columns of its own)
  uniq         deduplicate: one row per source_id (the first raw file wins)
  open_places  drop_closed: rows the source marks permanently closed go
  assigned     assign_cities: the nearest Gadaboo city within its radius, and whether the country agrees
  located      locate: rows in an extracted city whose country agrees, with the normalised name
  categorised  classify: the source's category mapped by the caller's rule, with a status
  staged       project: the caller's columns, for rows that are kept and have a name

Two things differ between the callers on purpose, and are arguments rather than copies:

- `unmapped` ("drop" or "keep"): what happens to a row whose category has no rule. A place needs a
  Gadaboo category to be shown, so places drop it. A lodging row has already passed its source's lodging
  filter, so hotels keep it (their mapping calls its kind "other"). Rows mapped to `exclude` always go.
- the columns: each caller lists its own, built on `shared_columns`.

Everything else is one rule: the name fields (`name_exprs`), and the fetch time (the raw file's entry in
the manifest, else the manifest's own; a row is never dropped for its file missing from the manifest).
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from typing import Literal

import duckdb

from .cities import City, Country
from .duck import rows, run, scalar, sql_str
from .raw_manifest import RawManifest
from .registry import SourceEntry
from .taxonomy import Status

NAME_LANG_TYPE = 'STRUCT("language" VARCHAR, value VARCHAR)[]'

# The columns every projection must give `pre`. names_by_lang is NAME_LANG_TYPE; a source with no local
# language code for a name variant may tag it 'local' (Wikidata's local label, Wikivoyage's `alt`).
PRE_COLUMNS = (
    "source_id",
    "name_raw",
    "names_by_lang",
    "category_primary",
    "category_hierarchy",
    "lat",
    "lon",
    "country",
    "address",
    "website",
    "phone",
    "licence",
    "closed",
    "raw_file",
)

# (source category, its hierarchy) -> (the mapped value, status). taxonomy.CategoryMap.resolve is one.
Classifier = Callable[[str | None, Sequence[str] | None], tuple[str | None, Status]]
Unmapped = Literal["drop", "keep"]


def load_cities_table(
    con: duckdb.DuckDBPyConnection, cities: Iterable[City], countries: dict[str, Country]
) -> None:
    run(
        con,
        """CREATE OR REPLACE TABLE cities (code VARCHAR, country VARCHAR, lat DOUBLE, lon DOUBLE,
           radius_km DOUBLE, min_lon DOUBLE, min_lat DOUBLE, max_lon DOUBLE, max_lat DOUBLE, languages VARCHAR[])""",
    )
    con.executemany(
        "INSERT INTO cities VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            [
                c.code,
                c.country,
                c.lat,
                c.lon,
                c.radius_km,
                *c.bbox,
                list(countries[c.country].languages) if c.country in countries else [],
            ]
            for c in cities
        ],
    )


def load_raw_files_table(con: duckdb.DuckDBPyConnection, manifest: RawManifest) -> None:
    """raw_files: each raw file of the manifest with its fetch time."""
    run(con, "CREATE OR REPLACE TABLE raw_files (file VARCHAR, fetched_at TIMESTAMPTZ)")
    if manifest.files:
        con.executemany(
            "INSERT INTO raw_files VALUES (?, ?)",
            [[name, f.fetched_at] for name, f in manifest.files.items()],
        )


def assign_cities_sql(source_table: str) -> str:
    """Nearest Gadaboo city within its radius, preferring cities in the record's own country.

    Adds city_code (NULL when no city is in range) and country_ok (false when the record names a
    different country than every city in range, e.g. a Zhuhai shop inside Macau's circle).
    """
    return f"""
        WITH cand AS (
          SELECT p.source_id, c.code, c.country AS city_country,
                 hav_km(p.lat, p.lon, c.lat, c.lon) AS dist_km, c.radius_km,
                 (p.country IS NOT NULL AND p.country = c.country) AS same_country
          FROM {source_table} p
          JOIN cities c ON p.lat BETWEEN c.min_lat AND c.max_lat AND p.lon BETWEEN c.min_lon AND c.max_lon
        ),
        best AS (
          SELECT source_id, code, city_country, dist_km FROM cand
          WHERE dist_km <= radius_km
          QUALIFY row_number() OVER (PARTITION BY source_id ORDER BY same_country DESC, dist_km, code) = 1
        )
        SELECT p.*, b.code AS city_code, b.dist_km AS city_dist_km,
               (b.code IS NOT NULL AND (p.country IS NULL OR p.country = b.city_country)) AS country_ok
        FROM {source_table} p LEFT JOIN best b USING (source_id)
    """


# --- the steps ---------------------------------------------------------------------------------------


def deduplicate(con: duckdb.DuckDBPyConnection) -> None:
    """pre -> uniq: one row per source_id; of a place repeated in several raw files, the first file's."""
    run(
        con,
        """CREATE OR REPLACE TABLE uniq AS SELECT * FROM pre
           QUALIFY row_number() OVER (PARTITION BY source_id ORDER BY raw_file) = 1""",
    )


def drop_closed(con: duckdb.DuckDBPyConnection) -> None:
    """uniq -> open_places."""
    run(con, "CREATE OR REPLACE TABLE open_places AS SELECT * FROM uniq WHERE NOT closed")


def assign_cities(con: duckdb.DuckDBPyConnection) -> None:
    """open_places -> assigned (needs the `cities` table)."""
    run(con, f"CREATE OR REPLACE TABLE assigned AS {assign_cities_sql('open_places')}")


def locate(con: duckdb.DuckDBPyConnection, extracted: Sequence[str]) -> None:
    """assigned -> located: rows whose city was extracted and whose country agrees, with `name` (the
    normalised name) and `cat_key` (the source category as one string)."""
    cities = ", ".join(sql_str(c) for c in extracted) or "NULL"
    run(
        con,
        f"""CREATE OR REPLACE TABLE located AS
            SELECT a.*, normalize_name(a.name_raw) AS name,
                   coalesce(a.category_primary, '') || '|' || coalesce(array_to_string(a.category_hierarchy, ' > '), '')
                     AS cat_key
            FROM assigned a
            WHERE a.country_ok AND a.city_code IN ({cities})""",
    )


def classify(con: duckdb.DuckDBPyConnection, classifier: Classifier) -> None:
    """located -> categorised: adds `category` (what the classifier maps the source category to) and
    `status`. The classifier runs once per distinct source category, not per row."""
    keys = rows(con, "SELECT DISTINCT cat_key, category_primary, category_hierarchy FROM located")
    run(con, "CREATE OR REPLACE TABLE catmap (cat_key VARCHAR, category VARCHAR, status VARCHAR)")
    resolved = []
    for k in keys:
        category, status = classifier(k["category_primary"], k["category_hierarchy"])
        resolved.append([k["cat_key"], category, status])
    if resolved:
        con.executemany("INSERT INTO catmap VALUES (?, ?, ?)", resolved)
    run(
        con,
        "CREATE OR REPLACE TABLE categorised AS "
        "SELECT l.*, m.category, m.status FROM located l JOIN catmap m USING (cat_key)",
    )


def kept_sql(unmapped: Unmapped, row: str = "p") -> str:
    """The status rule of the last step: 'drop' keeps mapped rows only; 'keep' also keeps rows whose
    category has no rule or is missing. Excluded rows go either way."""
    return f"{row}.status = 'mapped'" if unmapped == "drop" else f"{row}.status <> 'excluded'"


def name_exprs() -> dict[str, str]:
    """name, name_local and name_en of a `categorised` row p joined to its city c.

    name_local: the first name variant in one of the country's languages or tagged 'local', else the
    primary name when it is not Latin script. name_en: the first English variant, else the primary name
    when it is Latin script."""
    english = (
        "list_filter(p.names_by_lang, lambda x: x.\"language\" = 'en' OR starts_with(x.\"language\", 'en-'))"
    )
    local = (
        "list_filter(p.names_by_lang, "
        'lambda x: list_contains(c.languages, x."language") OR x."language" = \'local\')'
    )
    return {
        "name": "p.name",
        "name_local": f"coalesce(normalize_name({local}[1].value), CASE WHEN NOT is_latin(p.name) THEN p.name END)",
        "name_en": f"coalesce(normalize_name({english}[1].value), CASE WHEN is_latin(p.name) THEN p.name END)",
    }


def shared_columns(source: str, date: str, entry: SourceEntry, manifest: RawManifest) -> dict[str, str]:
    """The staged columns that mean the same for every source, as expressions over a `categorised` row p,
    its city c and its raw file f. A caller picks from these and adds its own."""
    fallback = f"CAST({sql_str(manifest.fetched_at)} AS TIMESTAMPTZ)" if manifest.fetched_at else "NULL"
    return {
        "source": sql_str(source),
        "source_id": "p.source_id",
        **name_exprs(),
        "category_source": "p.category_primary",
        "category": "p.category",
        "lat": "round(p.lat, 7)",
        "lon": "round(p.lon, 7)",
        "city_code": "p.city_code",
        "address": "normalize_name(p.address)",
        "website": "nullif(trim(p.website), '')",
        "phone": "nullif(trim(p.phone), '')",
        "licence": f"coalesce(p.licence, {sql_str(entry.licence)})",
        "fetched_at": f"coalesce(f.fetched_at, {fallback})",
        "raw_ref": f"{sql_str(f'raw/{source}/{date}/')} || parse_filename(p.raw_file)",
    }


def project(
    con: duckdb.DuckDBPyConnection, columns: dict[str, str], types: dict[str, str], *, unmapped: Unmapped
) -> None:
    """categorised -> staged: `columns` (name -> expression over p, c, f) cast to `types`, for the rows
    the status rule keeps that have a name. Needs the `cities` and `raw_files` tables."""
    assert list(columns) == list(types), "staged columns out of order"
    select = ",\n".join(f"CAST({expr} AS {types[col]}) AS {col}" for col, expr in columns.items())
    run(
        con,
        f"""CREATE OR REPLACE TABLE staged AS
            SELECT {select}
            FROM categorised p
            JOIN cities c ON c.code = p.city_code
            LEFT JOIN raw_files f ON f.file = parse_filename(p.raw_file)
            WHERE {kept_sql(unmapped)} AND p.name IS NOT NULL""",
    )


def run_chain(
    con: duckdb.DuckDBPyConnection,
    *,
    manifest: RawManifest,
    classifier: Classifier,
    columns: dict[str, str],
    types: dict[str, str],
    unmapped: Unmapped,
) -> None:
    """Every step from the caller's `pre` table to `staged`. The `cities` table must be loaded; the
    intermediate tables stay on the connection for the caller's statistics."""
    present = {r["column_name"] for r in rows(con, "DESCRIBE pre")}
    missing = [c for c in PRE_COLUMNS if c not in present]
    assert not missing, f"the projection lacks {missing}"
    load_raw_files_table(con, manifest)
    deduplicate(con)
    drop_closed(con)
    assign_cities(con)
    locate(con, manifest.cities())
    classify(con, classifier)
    project(con, columns, types, unmapped=unmapped)


def chain_counts(con: duckdb.DuckDBPyConnection) -> dict[str, int]:
    """What each step let through or dropped, the same for every caller."""
    raw_rows = scalar(con, "SELECT count(*) FROM pre")
    unique_rows = scalar(con, "SELECT count(*) FROM uniq")
    return {
        "raw_rows": raw_rows,
        "unique_rows": unique_rows,
        "duplicate_rows": raw_rows - unique_rows,
        "closed": scalar(con, "SELECT count(*) FROM uniq WHERE closed"),
        "no_city": scalar(con, "SELECT count(*) FROM assigned WHERE city_code IS NULL"),
        "country_mismatch": scalar(
            con, "SELECT count(*) FROM assigned WHERE city_code IS NOT NULL AND NOT country_ok"
        ),
        "located": scalar(con, "SELECT count(*) FROM located"),
        "staged_rows": scalar(con, "SELECT count(*) FROM staged"),
    }
