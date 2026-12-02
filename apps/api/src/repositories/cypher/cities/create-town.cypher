// A town someone looked up on OpenStreetMap, added as a city of its country. Its time zone is the country's
// (good enough for the day boundaries of a stop) until someone sets one.
MATCH (k:Country {iso: $countryIso})
MERGE (c:City {code: $code})
ON CREATE SET c.name = $name, c.lat = $lat, c.lon = $lon, c.kind = 'town', c.tz = k.tz, c.population = $population,
              c.searchName = $searchName, c.osmId = $osmId, c.addedBy = $userId, c.addedAt = $now
MERGE (c)-[:IN]->(k)
RETURN c {.code, .name, .lat, .lon} AS city, k.iso AS countryIso, k.name AS countryName
