// Save a place to the member's own list. Saving it again keeps the first date.
MATCH (u:User {id: $userId}), (a:Activity {id: $activityId})
MERGE (u)-[s:SAVED]->(a)
ON CREATE SET s.at = $now
RETURN s.at AS savedAt
