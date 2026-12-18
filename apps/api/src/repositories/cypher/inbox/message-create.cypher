// A message sent to the trip, kept so everyone on the trip can read it. Its items carry its id as messageId.
MATCH (t:Trip {id: $tripId})
CREATE (m:InboxMessage {
  id: $id, source: $source, sender: $from, senderName: $fromName, subject: $subject, text: $text,
  attachmentsJson: $attachmentsJson, receivedAt: $receivedAt
})
CREATE (t)-[:HAS_INBOX_MESSAGE]->(m)
RETURN m.id AS id
