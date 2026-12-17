// The member's saved places, newest first, each with the trips of theirs it is in. Places from trips they are no
// longer in are left out (they could not open them), but stay saved in case they come back.
MATCH (u:User {id: $userId})-[s:SAVED]->(a:Activity)-[:IN]->(c:City)
WHERE coalesce(a.hidden, false) = false
OPTIONAL MATCH (c)-[:IN]->(k:Country)
OPTIONAL MATCH (a)-[:FOR]->(t:Trip)<-[:MEMBER_OF]-(u)
WITH s, a, c, k, collect(DISTINCT t.id) AS tripIds
WHERE size(tripIds) > 0
OPTIONAL MATCH (a)-[:TAGGED]->(tg:Tag)
WITH s, a, c, k, tripIds, collect(tg.name) AS tags
RETURN a.id AS id, a.title AS title, c.code AS cityCode, c.name AS cityName, k.iso AS countryIso,
       a.lat AS lat, a.lon AS lon, tags, a.cover AS cover, a.summary AS summary, s.at AS savedAt, tripIds
ORDER BY s.at DESC, a.id ASC
LIMIT 500
