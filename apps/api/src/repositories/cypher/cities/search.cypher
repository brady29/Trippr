// City search for the add-stop box. $q is folded (lower case, no accents) and matched against the folded
// name, the code and the country; the biggest places come first so the 200 kept are the likely ones.
MATCH (c:City)-[:IN]->(k:Country)
WHERE coalesce(c.kind, 'city') <> 'station'
  AND ($q = ''
       OR coalesce(c.searchName, toLower(c.name)) CONTAINS $q
       OR c.code = toUpper($q)
       OR toLower(k.name) CONTAINS $q)
RETURN c {.code, .name, .lat, .lon, .population, .searchName} AS city, k.iso AS countryIso, k.name AS countryName
ORDER BY coalesce(c.population, 0) DESC, c.name
LIMIT $limit
