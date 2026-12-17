// guide: 'full' when the data pipeline has curated places here (listed catalogue places not looked up live), else 'basic'.
// Cities in a box around a point (the caller measures the real distance).
MATCH (c:City)-[:IN]->(k:Country)
WHERE c.lat >= $south AND c.lat <= $north AND c.lon >= $west AND c.lon <= $east
RETURN c {.code, .name, .lat, .lon, .population, .searchName} AS city, k.iso AS countryIso, k.name AS countryName, CASE WHEN size([(c)<-[:IN]-(g:Activity) WHERE g.catalogue = true AND g.listed = true AND g.liveSource IS NULL | 1]) > 0 THEN 'full' ELSE 'basic' END AS guide
