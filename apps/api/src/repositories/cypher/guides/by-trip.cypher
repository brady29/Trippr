// A trip's guides, optionally for one city (the caller's drafts are filtered out in code).
MATCH (u:User)-[:WROTE]->(g:Guide)-[:FOR]->(trip:Trip {id: $tripId})
WHERE $cityCode IS NULL OR g.cityCode = $cityCode
OPTIONAL MATCH (c:City {code: g.cityCode})
OPTIONAL MATCH (g)-[:MENTIONS]->(a:Activity)
WITH g, u, trip, c, collect(a.id) AS mentions
OPTIONAL MATCH (:User {id: $userId})-[m:MEMBER_OF]->(trip)
RETURN properties(g) AS g, u.id AS authorId, u.name AS authorName, trip.id AS tripId, trip.name AS tripName,
       c.name AS cityName, mentions, m.role AS role
ORDER BY g.updatedAt DESC
