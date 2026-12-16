// The Explore layer: catalogue places of this trip inside a box that the group has not taken up yet (nobody voted on
// or commented on them, and no route of this trip plans them), best ranked first. These are exactly the catalogue
// places the activity list leaves out. The caller measures the real distance and keeps the nearest.
// $tags (null: any) matches the place's colour tags or the enrichment's categories.
MATCH (a:Activity)-[:FOR]->(t:Trip {id: $tripId})
WHERE a.catalogue = true AND coalesce(a.listed, true) = true AND coalesce(a.hidden, false) = false
  AND a.lat >= $south AND a.lat <= $north AND a.lon >= $west AND a.lon <= $east
OPTIONAL MATCH (:User)-[v:VOTED]->(a)
WITH t, a, count(v) AS voters
WHERE voters = 0
OPTIONAL MATCH (cm:Comment)-[:ON]->(a)
WITH t, a, count(cm) AS comments
WHERE comments = 0
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(:Route)-[:HAS_STOP]->(s:Stop)-[:PLANS]->(a)
WITH a, count(s) AS plans
WHERE plans = 0
OPTIONAL MATCH (a)-[:TAGGED]->(tg:Tag)
WITH a, collect(tg.name) AS tags
WHERE $tags IS NULL OR any(x IN tags WHERE x IN $tags) OR any(x IN coalesce(a.enrichTags, []) WHERE x IN $tags)
RETURN a.id AS id, a.lat AS lat, a.lon AS lon
ORDER BY coalesce(a.rank, 1000000) ASC, coalesce(a.score, 0) DESC, a.id ASC
LIMIT $cap
