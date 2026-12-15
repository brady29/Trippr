// The best-known cities of some countries, for the trip setup planner: the ones trips have the most ideas in (a
// rough measure of how much Gadaboo knows; only counts leave this query, never the ideas), then the biggest.
UNWIND $isos AS iso
MATCH (c:City)-[:IN]->(k:Country {iso: iso})
WHERE coalesce(c.kind, 'city') <> 'station'
OPTIONAL MATCH (a:Activity)-[:IN]->(c)
WITH c, k, count(a) AS ideas
ORDER BY ideas DESC, coalesce(c.population, 0) DESC, c.name
WITH k, collect({c: c, ideas: ideas})[0..$perCountry] AS top
UNWIND top AS t
WITH k, t.c AS c, t.ideas AS ideas
RETURN c.code AS code, c.name AS name, c.lat AS lat, c.lon AS lon, c.population AS population,
       k.iso AS countryIso, k.name AS countryName, ideas
