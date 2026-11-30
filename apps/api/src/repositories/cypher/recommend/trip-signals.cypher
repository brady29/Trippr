// What the learned ranking trains on, in one read and never the vector: every visible activity of the trip that someone
// voted on or that is planned in some route, with each vote and when it was cast. An activity with no vote gets one
// empty entry in `votes` (userId null), which the repository drops.
MATCH (a:Activity)-[:FOR]->(t:Trip {id: $tripId})
WHERE coalesce(a.hidden, false) = false
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(:Route)-[:HAS_STOP]->(s:Stop)-[:PLANS]->(a)
WITH a, count(s) AS planCount
OPTIONAL MATCH (u:User)-[v:VOTED]->(a)
WITH a, planCount, collect({userId: u.id, value: v.value, at: v.at}) AS votes, count(v) AS voteCount
WHERE planCount > 0 OR voteCount > 0
OPTIONAL MATCH (a)-[:TAGGED]->(tg:Tag)
WITH a, planCount, votes, collect(tg.name) AS tags
OPTIONAL MATCH (a)-[:IN]->(c:City)
RETURN a.id AS id, c.code AS cityCode, coalesce(a.catalogue, false) AS catalogue, a.category AS category, a.rank AS rank, tags, votes, planCount
ORDER BY id
