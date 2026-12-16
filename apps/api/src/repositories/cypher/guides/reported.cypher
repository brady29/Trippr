// Ids of guides with reports nobody has dealt with yet, most reported first.
MATCH (r:GuideReport)-[:ON]->(g:Guide)
WHERE coalesce(r.cleared, false) = false
RETURN g.id AS id, count(r) AS n
ORDER BY n DESC
LIMIT 100
