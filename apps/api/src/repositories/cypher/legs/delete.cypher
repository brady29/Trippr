MATCH (r:Route)-[:HAS_STOP]->(s:Stop)-[:ARRIVES_VIA]->(l:Leg {id: $legId})
// Neo4j reads without locks: writing first locks r, so two writers at once see each other in the check below.
SET r._lock = true
REMOVE r._lock
WITH *
WHERE r.version = $version
SET r.version = r.version + 1, s.arriveMode = coalesce($arriveMode, s.arriveMode)
DETACH DELETE l
RETURN r.id AS routeId, r.version AS version
