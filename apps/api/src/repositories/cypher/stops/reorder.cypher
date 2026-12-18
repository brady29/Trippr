MATCH (r:Route {id: $routeId})
// Neo4j reads without locks: writing first locks r, so two writers at once see each other in the check below.
SET r._lock = true
REMOVE r._lock
WITH *
WHERE r.version = $version
SET r.version = r.version + 1
WITH r
UNWIND $orders AS o
MATCH (r)-[:HAS_STOP]->(x:Stop {id: o.id})
SET x.order = o.order
RETURN DISTINCT r.version AS version
