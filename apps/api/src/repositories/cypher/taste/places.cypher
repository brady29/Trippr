// Catalogue places by id, wherever they are: what the quiz's "this or that" picks need for the recommender, the
// photo lookup and the agent.
MATCH (a:Activity)
WHERE a.id IN $ids AND a.catalogue = true
OPTIONAL MATCH (a)-[:IN]->(c:City)
OPTIONAL MATCH (a)-[:TAGGED]->(tg:Tag)
WITH a, c, collect(tg.name) AS tags
RETURN a.id AS id, a.title AS title, a.category AS category, a.url AS url, a.lat AS lat, a.lon AS lon,
       a.wikidataQid AS wikidataQid, c.code AS cityCode, c.name AS cityName, tags
