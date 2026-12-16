// Every stop of every route of a trip, with its city's coordinates (null when the city has none).
MATCH (t:Trip {id: $tripId})-[:HAS_ROUTE]->(r:Route)-[:HAS_STOP]->(s:Stop)
OPTIONAL MATCH (s)-[:AT]->(c:City)
OPTIONAL MATCH (c)-[:IN]->(k:Country)
RETURN r.id AS routeId, r.name AS routeName, s.id AS stopId, s.order AS stopOrder,
       c.code AS cityCode, c.name AS cityName, c.lat AS lat, c.lon AS lon, k.iso AS countryIso
ORDER BY routeName, stopOrder
