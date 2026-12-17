// The group's own ideas, copied as new ideas in the new trip: the place and when it happens (dates already moved),
// never what it cost, who wrote it, its source link, votes or comments.
MATCH (t:Trip {id: $tripId})
UNWIND $ideas AS i
MATCH (src:Activity {id: i.fromId})-[:IN]->(c:City)
CREATE (a:Activity {id: i.id, title: src.title, createdAt: $now, createdBy: $userId})
SET a.when = i.when, a.mapsQuery = src.mapsQuery, a.website = src.website, a.ticketUrl = src.ticketUrl,
    a.reserveUrl = src.reserveUrl, a.mapsUrl = src.mapsUrl, a.lat = src.lat, a.lon = src.lon, a.address = src.address,
    a.placeStatus = coalesce(src.placeStatus, 'unplaced'), a.cover = src.cover
CREATE (a)-[:IN]->(c)
CREATE (a)-[:FOR]->(t)
WITH a, src
OPTIONAL MATCH (src)-[:TAGGED]->(tg:Tag)
WITH a, collect(tg) AS tags
FOREACH (tg IN tags | MERGE (a)-[:TAGGED]->(tg))
RETURN count(a) AS ideas
