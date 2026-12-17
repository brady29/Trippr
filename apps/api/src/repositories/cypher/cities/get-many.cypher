// guide: 'full' when the data pipeline has curated places here (listed catalogue places not looked up live), else 'basic'.
MATCH (c:City)-[:IN]->(k:Country)
WHERE c.code IN $codes
RETURN c {.code, .name, .lat, .lon} AS city, k.iso AS countryIso, k.name AS countryName, CASE WHEN size([(c)<-[:IN]-(g:Activity) WHERE g.catalogue = true AND g.listed = true AND g.liveSource IS NULL | 1]) > 0 THEN 'full' ELSE 'basic' END AS guide
