MATCH (trip:Trip {id: $tripId})
CREATE (t:Todo)-[:FOR]->(trip)
SET t += $props
RETURN properties(t) AS t
