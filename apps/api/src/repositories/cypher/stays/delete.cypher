MATCH (r:Route)-[:HAS_STOP]->(s:Stop {id: $stopId})-[st:STAYS_AT]->(:Hotel {id: $hotelId})
// Neo4j reads without locks: writing first locks r, so two writers at once see each other in the check below.
SET r._lock = true
REMOVE r._lock
WITH *
WHERE r.version = $version
SET r.version = r.version + 1
DELETE st
RETURN r.id AS routeId, r.version AS version
