"""Survivorship: a cluster in, one surviving value per field out, by source precedence.

Used as SQL aggregates over the members of a cluster (GROUP BY the cluster), by the places merge
(match.py, a precedence per field) and the hotels merge (stay/hotels.py, one precedence for every field).

The rule, the same for both: of the members that have the field, take the one whose source comes first
in the precedence list; a source the list does not name comes after all of them; between two records of
the same rank the smaller source_id wins, so the result does not depend on the order rows are read in.
"""

from __future__ import annotations

from collections.abc import Sequence

from .duck import sql_str
from .quality import licence_parts_sql


def precedence_rank_sql(precedence: Sequence[str], source: str = "source") -> str:
    """A CASE giving `source` its place in `precedence` (0 is best; sources not named come last)."""
    whens = " ".join(f"WHEN {sql_str(s)} THEN {i}" for i, s in enumerate(precedence))
    return f"CASE {source} {whens} ELSE {len(precedence)} END"


def record_order_sql(precedence: Sequence[str], *, penalty: str | None = None) -> str:
    """ORDER BY terms that put a cluster's records best first: precedence rank (plus an optional
    `penalty` expression, e.g. to demote a generic value), then source_id."""
    rank = precedence_rank_sql(precedence)
    return f"{rank} + ({penalty}), source_id" if penalty else f"{rank}, source_id"


def survivor_sql(
    column: str,
    precedence: Sequence[str],
    *,
    take: str | None = None,
    where: str | None = None,
    penalty: str | None = None,
) -> str:
    """The aggregate that picks `column` from the best record that has one (NULL when none has).

    `take` returns another expression of that same record (its `source`, say); `where` leaves records
    out of the running; `penalty` is added to a record's precedence rank."""
    condition = f"{column} IS NOT NULL" + (f" AND {where}" if where else "")
    order = record_order_sql(precedence, penalty=penalty)
    return f"arg_min({take or column}, ROW({order})) FILTER (WHERE {condition})"


def licences_sql(column: str = "licence") -> str:
    """The aggregate for a merged record's licences: every licence id of every member, sorted, once each
    (a member's "A AND B" expression counts as A and as B, as quality.licence_parts splits it)."""
    return f"list_sort(list_distinct(flatten(list({licence_parts_sql(column)}))))"
