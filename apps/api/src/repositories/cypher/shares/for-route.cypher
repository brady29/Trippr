// The route's live share (not revoked), if it has one.
MATCH (s:Share {routeId: $routeId})-[:OF]->(:Route)
WHERE s.revokedAt IS NULL
RETURN s {.id, .slug, .routeId, .tripId, .createdAt, .revokedAt, .showNames, .listed, .views, .copies} AS share
ORDER BY s.createdAt DESC
LIMIT 1
