// Replaces the thread's messages (also used to clear it; the day's count stays).
// Creates the thread when an AI app writes to it before the member has asked anything.
MATCH (u:User {id: $userId})
MERGE (t:AssistantThread {id: $id})
  ON CREATE SET t.tripId = $tripId, t.dayCount = 0
MERGE (u)-[:ASKED]->(t)
SET t.messagesJson = $messagesJson, t.updatedAt = $now
RETURN t.id AS id
