// One more copy: the running total, and the copy times of the last 90 days (older ones dropped) for the gallery.
// The new trip remembers where it came from.
MATCH (s:Share {id: $id}), (t:Trip {id: $tripId})
SET s.copies = coalesce(s.copies, 0) + 1,
    s.recentCopies = [x IN coalesce(s.recentCopies, []) WHERE x >= $since] + [$now]
CREATE (t)-[:COPIED_FROM {at: $now}]->(s)
RETURN s.copies AS copies
