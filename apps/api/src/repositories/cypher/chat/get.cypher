// One message, its trip, and the asking member's role there.
MATCH (m:Message {id: $id})-[:IN]->(t:Trip)
OPTIONAL MATCH (:User {id: $userId})-[r:MEMBER_OF]->(t)
RETURN properties(m) AS m, t.id AS tripId, r.role AS role
