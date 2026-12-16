// One held message with its text, for adding it to a trip.
MATCH (u:User)-[:HOLDS]->(m:HeldMessage {id: $id})
RETURN m.id AS id, u.id AS userId, m.receivedAt AS receivedAt, m.sender AS sender, m.senderName AS senderName,
       m.subject AS subject, m.text AS text, m.itemsJson AS itemsJson, m.status AS status, m.tripId AS tripId,
       m.note AS note, m.verified AS verified, m.travellers AS travellers
