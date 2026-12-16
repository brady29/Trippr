// A new guide by $userId on the trip $tripId.
MATCH (u:User {id: $userId}), (trip:Trip {id: $tripId})
CREATE (u)-[:WROTE]->(g:Guide)
CREATE (g)-[:FOR]->(trip)
SET g += $props
RETURN g.id AS id
