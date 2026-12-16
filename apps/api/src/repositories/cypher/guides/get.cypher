// One guide, with its author, trip, city, mentions and the caller's role on its trip.
MATCH (u:User)-[:WROTE]->(g:Guide {id: $id})-[:FOR]->(trip:Trip)
OPTIONAL MATCH (c:City {code: g.cityCode})
OPTIONAL MATCH (g)-[:MENTIONS]->(a:Activity)
WITH g, u, trip, c, collect(a.id) AS mentions
OPTIONAL MATCH (:User {id: $userId})-[m:MEMBER_OF]->(trip)
RETURN properties(g) AS g, u.id AS authorId, u.name AS authorName, trip.id AS tripId, trip.name AS tripName,
       c.name AS cityName, mentions, m.role AS role
