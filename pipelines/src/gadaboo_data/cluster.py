"""Clustering: accepted pairs in, clusters with a spread guard out.

One union-find for every merge in the pipeline (places in match.py, hotels in stay/hotels.py). The caller
decides which pairs are accepted and in what order they are tried (best first); this module joins them and
refuses a join that would make a cluster wider than the caller's limit, so a chain of individually good
pairs (A-B, B-C, C-D ...) cannot grow into one "place" that spans a street.
"""

from __future__ import annotations

from collections.abc import Hashable, Mapping, Sequence
from dataclasses import dataclass
from typing import TypeVar

from .cities import haversine_km

K = TypeVar("K", bound=Hashable)

# Above this many member pairs the guard compares each member with the merged centre instead.
EXACT_SPREAD_PAIRS = 4000


def _dist_m(p: tuple[float, float], q: tuple[float, float]) -> float:
    return 1000 * haversine_km(p[0], p[1], q[0], q[1])


class SpreadGuardedClusters[K: Hashable]:
    """Union-find that refuses a merge when the merged cluster would be wider than max_spread_m."""

    def __init__(self, coords: Mapping[K, tuple[float, float]], max_spread_m: float) -> None:
        self.coords = coords
        self.max_spread_m = max_spread_m
        self.parent: dict[K, K] = {}
        self.members: dict[K, list[K]] = {}
        self.refused = 0

    def find(self, x: K) -> K:
        self.parent.setdefault(x, x)
        self.members.setdefault(x, [x])
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[x] != root:
            self.parent[x], x = root, self.parent[x]
        return root

    def _wide(self, a: list[K], b: list[K]) -> bool:
        # Each side is already within the limit, so only pairs across the two sides can break it.
        if len(a) * len(b) > EXACT_SPREAD_PAIRS:  # very large clusters: each member against the centre
            pts = [self.coords[m] for m in a + b]
            lat0 = sum(p[0] for p in pts) / len(pts)
            lon0 = sum(p[1] for p in pts) / len(pts)
            return any(_dist_m((lat0, lon0), p) > self.max_spread_m / 2 for p in pts)
        return any(_dist_m(self.coords[x], self.coords[y]) > self.max_spread_m for x in a for y in b)

    def union(self, a: K, b: K) -> bool:
        """Join the clusters of a and b; False when the spread guard refuses."""
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return True
        if self._wide(self.members[ra], self.members[rb]):
            self.refused += 1
            return False
        if len(self.members[ra]) < len(self.members[rb]):
            ra, rb = rb, ra
        self.parent[rb] = ra
        self.members[ra].extend(self.members.pop(rb))
        return True


@dataclass(frozen=True)
class Clusters[K: Hashable]:
    representative: dict[K, K]  # every record -> the smallest member of its cluster (itself when alone)
    held: list[bool]  # per input pair, in input order: its two records ended up in one cluster
    refused: int  # pairs the spread guard turned down

    @property
    def count(self) -> int:
        return len(set(self.representative.values()))


def cluster_pairs[K: Hashable](
    pairs: Sequence[tuple[K, K]], coords: Mapping[K, tuple[float, float]], max_spread_m: float
) -> Clusters[K]:
    """Cluster the records of `coords` (record -> (lat, lon)) by the accepted `pairs`, tried in the order
    given: the caller sorts them best first, because an earlier pair can make the guard refuse a later one.
    A cluster's representative is its smallest member, so it does not depend on the order of the pairs."""
    guard: SpreadGuardedClusters[K] = SpreadGuardedClusters(coords, max_spread_m)
    held = [guard.union(a, b) for a, b in pairs]
    representative: dict[K, K] = {}
    for record in coords:
        root = guard.find(record)
        if root not in representative:
            smallest = min(guard.members[root])  # type: ignore[type-var]
            for member in guard.members[root]:
                representative[member] = smallest
    return Clusters(representative, held, guard.refused)
