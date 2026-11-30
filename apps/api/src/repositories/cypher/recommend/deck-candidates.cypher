// The swipe deck's pool for one member: the trip's visible, listed activities (in one city, or all) that the member has
// not voted on, with the others' net votes. The deck service orders them; the cards are read with activities/list.
MATCH (a:Activity)-[:FOR]->(:Trip {id: $tripId}), (a)-[:IN]->(c:City)
WHERE coalesce(a.hidden, false) = false AND coalesce(a.listed, true) = true
  AND ($cityCode IS NULL OR c.code = $cityCode)
OPTIONAL MATCH (:User {id: $userId})-[mine:VOTED]->(a)
WITH a, c, mine
WHERE mine IS NULL
OPTIONAL MATCH (a)-[:TAGGED]->(tg:Tag)
WITH a, c, collect(tg.name) AS tags
OPTIONAL MATCH (:User)-[v:VOTED]->(a)
WITH a, c, tags, sum(coalesce(v.value, 0)) AS votes
RETURN a.id AS id, a.title AS title, c.code AS cityCode, coalesce(a.catalogue, false) AS catalogue, a.category AS category,
       a.rank AS rank, a.score AS score, tags, votes
ORDER BY id
