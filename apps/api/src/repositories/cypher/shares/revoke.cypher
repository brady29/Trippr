// Revoke the route's public link: the slug keeps answering, but only with "not shared any more".
MATCH (s:Share {routeId: $routeId})
WHERE s.revokedAt IS NULL
SET s.revokedAt = $now, s.listed = false
RETURN count(s) AS revoked
