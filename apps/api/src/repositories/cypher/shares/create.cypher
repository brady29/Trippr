// A route's public link (feature 13). One live Share per route: making it again after a revoke gives a new slug.
// The share hangs off the route, so deleting the route takes the page with it.
MATCH (t:Trip)-[:HAS_ROUTE]->(r:Route {id: $routeId})
CREATE (s:Share {id: $id, slug: $slug, routeId: $routeId, tripId: t.id, createdBy: $userId, createdAt: $now,
                 showNames: $showNames, listed: $listed, views: 0, copies: 0})
SET s.demo = $demo
CREATE (s)-[:OF]->(r)
RETURN s {.id, .slug, .routeId, .tripId, .createdAt, .revokedAt, .showNames, .listed, .views, .copies} AS share
