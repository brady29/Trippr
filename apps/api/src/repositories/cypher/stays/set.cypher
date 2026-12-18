// Shortlist, choose or book a hotel for a stop. A route-structure write.
MATCH (t:Trip)-[:HAS_ROUTE]->(r:Route)-[:HAS_STOP]->(s:Stop {id: $stopId})
// Neo4j reads without locks: writing first locks r, so two writers at once see each other in the check below.
SET r._lock = true
REMOVE r._lock
WITH *
WHERE r.version = $version
MATCH (h:Hotel {id: $hotelId})-[:FOR]->(t)
SET r.version = r.version + 1
MERGE (s)-[st:STAYS_AT]->(h)
SET st.status = $status, st.rooms = $rooms, st.at = $now, st.arrive = $arrive, st.depart = $depart, st.freeCancelUntil = $freeCancelUntil
RETURN r.id AS routeId, r.version AS version
