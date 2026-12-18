// Revoke the route's public link: the slug keeps answering, but only with "not shared any more".
MATCH (s:Share {routeId: $routeId})
// Neo4j reads without locks: writing first locks s, so two writers at once see each other in the check below.
SET s._lock = true
REMOVE s._lock
WITH *
WHERE s.revokedAt IS NULL
SET s.revokedAt = $now, s.listed = false
RETURN count(s) AS revoked
