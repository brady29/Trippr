// Mail to someone's own address that couldn't be matched to one of their trips: it waits, already read, for them to pick.
MATCH (u:User {id: $userId})
CREATE (m:HeldMessage {
  id: $id, receivedAt: $receivedAt, sender: $from, senderName: $fromName, subject: $subject, text: $text,
  itemsJson: $itemsJson, verified: $verified, travellers: $travellers, status: 'waiting', tripId: null, note: $note
})
CREATE (u)-[:HOLDS]->(m)
RETURN m.id AS id
