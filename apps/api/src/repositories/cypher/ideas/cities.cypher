// For each city asked about: where it is, how big, and how many ideas the trip already has there.
UNWIND $codes AS code
MATCH (c:City {code: code})
OPTIONAL MATCH (c)-[:IN]->(k:Country)
OPTIONAL MATCH (:Trip {id: $tripId})<-[:FOR]-(a:Activity)-[:IN]->(c)
WITH c, k, count(a) AS ideas
RETURN c.code AS code, c.name AS name, c.lat AS lat, c.lon AS lon, c.population AS population,
       k.iso AS countryIso, ideas
