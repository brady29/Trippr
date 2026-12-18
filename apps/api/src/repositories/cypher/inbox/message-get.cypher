// One of the trip's messages with its text.
MATCH (:Trip {id: $tripId})-[:HAS_INBOX_MESSAGE]->(m:InboxMessage {id: $id})
RETURN m.id AS id, m.source AS source, m.sender AS sender, m.senderName AS senderName, m.subject AS subject,
       m.receivedAt AS receivedAt, m.attachmentsJson AS attachmentsJson, m.text AS text
