// For each city asked about: where it is, how big, how many ideas the trip already has there, and how many of
// those are picks (seed/picks/), which don't stop a Wikidata lookup.
UNWIND $codes AS code
MATCH (c:City {code: code})
OPTIONAL MATCH (c)-[:IN]->(k:Country)
OPTIONAL MATCH (:Trip {id: $tripId})<-[:FOR]-(a:Activity)-[:IN]->(c)
WITH c, k, count(a) AS ideas, sum(CASE WHEN a.liveSource = 'picks' THEN 1 ELSE 0 END) AS picks
RETURN c.code AS code, c.name AS name, c.lat AS lat, c.lon AS lon, c.population AS population,
       k.iso AS countryIso, ideas, picks
