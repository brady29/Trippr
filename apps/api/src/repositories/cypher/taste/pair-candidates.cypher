// Well-known catalogue places of some categories, for the quiz's "this or that" pairs: listed, not hidden, among each
// city's best, those with a Wikidata item (so a photo is likely) first.
MATCH (a:Activity)-[:IN]->(c:City)
WHERE a.catalogue = true AND coalesce(a.listed, true) = true AND coalesce(a.hidden, false) = false
  AND a.category IN $categories AND a.rank <= $maxRank
RETURN a.id AS id, a.title AS title, a.category AS category, a.rank AS rank, c.code AS cityCode, c.name AS cityName,
       a.wikidataQid IS NOT NULL AS hasQid
ORDER BY hasQid DESC, a.rank ASC, a.id ASC
LIMIT 600
