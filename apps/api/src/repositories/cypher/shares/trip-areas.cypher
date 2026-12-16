// The areas a trip keeps in some cities (to copy with a shared route).
MATCH (a:Area)-[:FOR]->(:Trip {id: $tripId}), (a)-[:IN]->(c:City)
WHERE c.code IN $cityCodes
RETURN a.id AS id
ORDER BY a.name
