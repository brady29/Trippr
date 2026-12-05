// Countries by name or code, for the trip setup "where" box.
MATCH (k:Country)
WHERE $q = '' OR toLower(k.name) CONTAINS $q OR k.iso = toUpper($q)
OPTIONAL MATCH (c:City)-[:IN]->(k)
WITH k, count(c) AS cities
RETURN k.iso AS iso, k.name AS name, cities
ORDER BY CASE WHEN toLower(k.name) STARTS WITH $q THEN 0 ELSE 1 END, cities DESC, k.name
LIMIT 12
