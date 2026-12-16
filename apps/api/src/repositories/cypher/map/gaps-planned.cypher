// Every activity a route of the trip plans, with its pin, its lookup status and its city.
MATCH (t:Trip {id: $tripId})-[:HAS_ROUTE]->(r:Route)-[:HAS_STOP]->(s:Stop)-[:PLANS]->(a:Activity)
OPTIONAL MATCH (a)-[:IN]->(c:City)
OPTIONAL MATCH (c)-[:IN]->(k:Country)
RETURN r.id AS routeId, r.name AS routeName, s.id AS stopId, a.id AS id, a.title AS title, a.mapsQuery AS mapsQuery,
       a.lat AS lat, a.lon AS lon, a.placeStatus AS placeStatus, c.code AS cityCode, c.name AS cityName,
       c.lat AS cityLat, c.lon AS cityLon, k.iso AS countryIso
ORDER BY routeName, a.title
