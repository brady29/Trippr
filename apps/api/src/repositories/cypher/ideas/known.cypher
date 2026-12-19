// The places a trip already has in some cities, so a pick it has under another id isn't added twice.
MATCH (:Trip {id: $tripId})<-[:FOR]-(a:Activity)-[:IN]->(c:City)
WHERE c.code IN $codes
RETURN c.code AS city, a.title AS title, a.mapsQuery AS mapsQuery, a.lat AS lat, a.lon AS lon
