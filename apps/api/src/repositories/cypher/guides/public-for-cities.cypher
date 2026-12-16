// Reviewed public guides for some cities, from trips other than $tripId.
MATCH (u:User)-[:WROTE]->(g:Guide)-[:FOR]->(trip:Trip)
WHERE g.cityCode IN $cityCodes AND trip.id <> $tripId AND g.status = 'published' AND g.visibility = 'public' AND g.review = 'approved'
WITH u, g, trip ORDER BY g.publishedAt DESC LIMIT $limit
OPTIONAL MATCH (c:City {code: g.cityCode})
OPTIONAL MATCH (g)-[:MENTIONS]->(a:Activity)
WITH g, u, trip, c, collect(a.id) AS mentions
OPTIONAL MATCH (:User {id: $userId})-[m:MEMBER_OF]->(trip)
RETURN properties(g) AS g, u.id AS authorId, u.name AS authorName, trip.id AS tripId, trip.name AS tripName,
       c.name AS cityName, mentions, m.role AS role
