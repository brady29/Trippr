// A share by its slug, with its route (null once the route was deleted).
MATCH (s:Share {slug: $slug})
OPTIONAL MATCH (s)-[:OF]->(r:Route)
RETURN s {.id, .slug, .routeId, .tripId, .createdAt, .revokedAt, .showNames, .listed, .views, .copies} AS share, r.id AS liveRouteId
