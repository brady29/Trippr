// Change a live share's settings. A null leaves that one as it is.
MATCH (s:Share {id: $id})
// Neo4j reads without locks: writing first locks s, so two writers at once see each other in the check below.
SET s._lock = true
REMOVE s._lock
WITH *
WHERE s.revokedAt IS NULL
SET s.showNames = coalesce($showNames, s.showNames), s.listed = coalesce($listed, s.listed)
RETURN s {.id, .slug, .routeId, .tripId, .createdAt, .revokedAt, .showNames, .listed, .views, .copies} AS share
