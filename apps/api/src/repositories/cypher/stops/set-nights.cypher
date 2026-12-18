// Several stops' nights at once (a trade between two stops). A route-structure write.
MATCH (r:Route {id: $routeId})
// Neo4j reads without locks: writing first locks r, so two writers at once see each other in the check below.
SET r._lock = true
REMOVE r._lock
WITH *
WHERE r.version = $version
SET r.version = r.version + 1
WITH r
UNWIND $nights AS n
MATCH (r)-[:HAS_STOP]->(s:Stop {id: n.stopId})
SET s.nights = n.nights
RETURN DISTINCT r.version AS version
