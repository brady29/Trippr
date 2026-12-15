// Every trip's current route (or its first, when none is marked), for the daily flight snapshot. The made-up demo
// trip is left out: it isn't worth the provider's request budget.
MATCH (t:Trip)-[:HAS_ROUTE]->(r:Route)
WHERE coalesce(t.sample, false) = false
RETURN t.id AS tripId, r.id AS routeId, r.isCurrent AS isCurrent, r.createdAt AS createdAt
ORDER BY tripId, createdAt
