// Areas to stay in, copied as new areas: the name, vibes and where it is. A note the group wrote stays behind, but
// a note from Gadaboo's own data (source set) comes along. No votes or hotels.
MATCH (t:Trip {id: $tripId})
UNWIND $areas AS row
MATCH (src:Area {id: row.fromId})-[:IN]->(c:City)
CREATE (a:Area {id: row.id, name: src.name, createdAt: $now, createdBy: $userId})
SET a.vibes = src.vibes, a.lat = src.lat, a.lon = src.lon, a.radiusKm = src.radiusKm, a.source = src.source,
    a.note = CASE WHEN src.source IS NULL THEN null ELSE src.note END
CREATE (a)-[:IN]->(c)
CREATE (a)-[:FOR]->(t)
RETURN count(a) AS areas
