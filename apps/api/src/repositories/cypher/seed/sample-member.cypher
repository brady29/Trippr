// Invented people on the demo trip. They have no sign-in: their ids match no token the app issues.
MATCH (t:Trip {id: $tripId})
UNWIND $members AS row
MERGE (u:User {id: row.id})
ON CREATE SET u.name = row.name, u.createdAt = $now
MERGE (u)-[m:MEMBER_OF]->(t)
ON CREATE SET m.at = $now, m.role = row.role
