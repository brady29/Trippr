MATCH (:User {id: $userId})-[:HOLDS]->(m:HeldMessage)
RETURN m.id AS id, $userId AS userId, m.receivedAt AS receivedAt, m.sender AS sender, m.senderName AS senderName,
       m.subject AS subject, m.itemsJson AS itemsJson, m.status AS status, m.tripId AS tripId, m.note AS note,
       m.verified AS verified, m.travellers AS travellers
ORDER BY m.receivedAt DESC, m.id
LIMIT $limit
