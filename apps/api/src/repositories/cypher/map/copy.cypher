// A saved place from another trip copied into this one as a new idea: its name, city, pin, links and tags. Votes,
// comments and plans stay with the original.
MATCH (src:Activity {id: $sourceId})-[:IN]->(c:City), (t:Trip {id: $tripId})
CREATE (a:Activity {id: $id, title: src.title, createdAt: $now, createdBy: $userId})
SET a.url = src.url, a.when = src.when, a.costCad = src.costCad, a.mapsQuery = src.mapsQuery,
    a.website = src.website, a.ticketUrl = src.ticketUrl, a.reserveUrl = src.reserveUrl, a.mapsUrl = src.mapsUrl,
    a.lat = src.lat, a.lon = src.lon, a.address = src.address, a.cover = src.cover, a.copiedFrom = src.id,
    a.placeStatus = CASE WHEN src.lat IS NULL THEN 'unplaced' ELSE coalesce(src.placeStatus, 'placed') END
CREATE (a)-[:IN]->(c)
CREATE (a)-[:FOR]->(t)
WITH a, src
MATCH (src)-[:TAGGED]->(tg:Tag)
MERGE (a)-[:TAGGED]->(tg)
