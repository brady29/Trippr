MATCH (t:Todo)-[:FOR]->(:Trip {id: $tripId})
RETURN properties(t) AS t
