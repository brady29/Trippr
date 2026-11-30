// What the media lookup needs about a trip's activities.
MATCH (a:Activity)-[:FOR]->(:Trip {id: $tripId})
WHERE a.id IN $ids
OPTIONAL MATCH (a)-[:IN]->(c:City)
RETURN a.id AS id, a.title AS title, a.url AS url, a.lat AS lat, a.lon AS lon, a.wikidataQid AS wikidataQid, a.category AS category,
       c.name AS cityName
