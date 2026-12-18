"""Clustering: accepted pairs in, clusters with a spread guard out. One suite for the places merge
(match.py) and the hotels merge (stay/hotels.py), which both call cluster.cluster_pairs."""

from __future__ import annotations

from gadaboo_data.cluster import EXACT_SPREAD_PAIRS, SpreadGuardedClusters, cluster_pairs

LON_PER_METRE = 1 / (111_320 * 0.8192)  # cos(35 degrees)


def east(metres: float) -> tuple[float, float]:
    return (35.0, 139.0 + metres * LON_PER_METRE)


def test_pairs_join_transitively_and_records_without_a_pair_stay_alone():
    coords = {r: east(10 * i) for i, r in enumerate("abcde")}
    clusters = cluster_pairs([("a", "b"), ("c", "b"), ("c", "d")], coords, max_spread_m=500)
    assert clusters.representative == {"a": "a", "b": "a", "c": "a", "d": "a", "e": "e"}
    assert clusters.held == [True, True, True] and clusters.refused == 0 and clusters.count == 2


def test_the_representative_is_the_smallest_member_whatever_the_order_of_the_pairs():
    coords = {k: east(k) for k in (7, 3, 9, 5)}
    one = cluster_pairs([(9, 7), (7, 5), (5, 3)], coords, 500).representative
    other = cluster_pairs([(3, 5), (9, 5), (7, 9)], coords, 500).representative
    assert one == other == {7: 3, 3: 3, 9: 3, 5: 3}


def test_the_spread_guard_refuses_a_merge_that_would_make_a_wide_cluster():
    coords = {"a": east(0), "b": east(300), "c": east(600)}
    guard = SpreadGuardedClusters(coords, max_spread_m=500)
    assert guard.union("a", "b") and guard.union("b", "c") is False  # a-c would be 600 m
    assert guard.find("a") == guard.find("b") != guard.find("c")
    assert guard.refused == 1


def test_a_chain_of_good_pairs_splits_where_it_gets_too_wide():
    """Each neighbour pair is 89 m apart; the limit decides how much of the chain is one cluster."""
    coords = {1: (35.0, 139.0), 2: (35.0008, 139.0), 3: (35.0016, 139.0)}
    pairs = [(1, 2), (2, 3)]
    assert cluster_pairs(pairs, coords, 200).representative == {1: 1, 2: 1, 3: 1}
    narrow = cluster_pairs(pairs, coords, 150)  # 178 m end to end is over the limit
    assert narrow.representative == {1: 1, 2: 1, 3: 3}
    assert narrow.held == [True, False] and narrow.refused == 1 and narrow.count == 2


def test_a_cluster_that_must_split_goes_to_the_pairs_tried_first():
    """Four records 200 m apart on a line with a 450 m limit: the whole line (600 m) cannot be one
    cluster, and which records stay together depends on which pairs come first, so callers sort best first."""
    coords = {r: east(200 * i) for i, r in enumerate("abcd")}
    ends_first = cluster_pairs([("a", "b"), ("c", "d"), ("b", "c")], coords, 450)
    assert ends_first.representative == {"a": "a", "b": "a", "c": "c", "d": "c"}
    assert ends_first.held == [True, True, False]
    middle_first = cluster_pairs([("b", "c"), ("a", "b"), ("c", "d")], coords, 450)
    assert middle_first.representative == {"a": "a", "b": "a", "c": "a", "d": "d"}
    assert middle_first.held == [True, True, False] and middle_first.refused == 1


def test_a_merge_is_refused_when_any_two_members_would_be_too_far_apart():
    coords = {"a": east(0), "b": east(100), "c": east(200)}
    clusters = cluster_pairs([("a", "c"), ("a", "b"), ("b", "c")], coords, 150)
    assert clusters.held == [False, True, False]  # a-c is 200 m apart; a-b joins; then c would widen it
    assert clusters.representative["c"] == "c"


def test_a_pair_already_in_one_cluster_holds_and_is_not_counted_as_refused():
    coords = {r: east(0) for r in "abc"}
    clusters = cluster_pairs([("a", "b"), ("b", "c"), ("a", "c")], coords, 500)
    assert clusters.held == [True, True, True] and clusters.refused == 0


def test_very_large_clusters_are_checked_against_their_centre():
    """Past EXACT_SPREAD_PAIRS member pairs the guard compares each member with the merged centre
    (half the limit) instead of every pair."""
    n = int(EXACT_SPREAD_PAIRS**0.5) + 2
    left = [f"l{i:03d}" for i in range(n)]
    right = [f"r{i:03d}" for i in range(n)]
    coords = {**{k: east(0) for k in left}, **{k: east(100) for k in right}, "far": east(400)}
    pairs = [(left[0], k) for k in left[1:]] + [(right[0], k) for k in right[1:]] + [(left[0], right[0])]
    clusters = cluster_pairs(pairs, coords, 150)
    assert all(clusters.held) and clusters.count == 2
    apart = {**coords, **{k: east(200) for k in right}}
    assert cluster_pairs(pairs, apart, 150).held[-1] is False
