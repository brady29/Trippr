// Newest first, before a message ($beforeAt and $beforeId null: the latest).
MATCH (m:Message)-[:IN]->(:Trip {id: $tripId})
WHERE $beforeAt IS NULL OR m.createdAt < $beforeAt OR (m.createdAt = $beforeAt AND m.id < $beforeId)
RETURN properties(m) AS m
ORDER BY m.createdAt DESC, m.id DESC
LIMIT $limit
