MATCH (t:Todo {id: $id})-[:FOR]->(trip:Trip)
OPTIONAL MATCH (:User {id: $userId})-[m:MEMBER_OF]->(trip)
RETURN properties(t) AS t, trip.id AS tripId, m.role AS role
