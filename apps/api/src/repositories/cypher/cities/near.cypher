// Cities in a box around a point (the caller measures the real distance).
MATCH (c:City)-[:IN]->(k:Country)
WHERE c.lat >= $south AND c.lat <= $north AND c.lon >= $west AND c.lon <= $east
RETURN c {.code, .name, .lat, .lon, .population, .searchName} AS city, k.iso AS countryIso, k.name AS countryName
