// The trip's messages without their text, newest first.
MATCH (:Trip {id: $tripId})-[:HAS_INBOX_MESSAGE]->(m:InboxMessage)
RETURN m.id AS id, m.source AS source, m.sender AS sender, m.senderName AS senderName, m.subject AS subject,
       m.receivedAt AS receivedAt, m.attachmentsJson AS attachmentsJson
ORDER BY m.receivedAt DESC, m.id
LIMIT $limit
