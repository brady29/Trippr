// Keeps a trip's newest $keep messages and deletes the rest, so kept text doesn't grow without end. Their items stay.
MATCH (:Trip {id: $tripId})-[:HAS_INBOX_MESSAGE]->(m:InboxMessage)
WITH m
ORDER BY m.receivedAt DESC, m.id DESC
SKIP $keep
DETACH DELETE m
