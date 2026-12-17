// Cities with no coordinates (a stop there would have no place on the map), with their country.
MATCH (c:City)
WHERE c.lat IS NULL OR c.lon IS NULL
OPTIONAL MATCH (c)-[:IN]->(k:Country)
RETURN c.code AS code, c.name AS name, k.iso AS countryIso
ORDER BY c.code
