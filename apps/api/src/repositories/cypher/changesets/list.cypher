// A trip's most recent change sets, newest first, with their routes as they are now.
MATCH (c:ChangeSet {tripId: $tripId})
WITH c
ORDER BY c.createdAt DESC
LIMIT $limit
OPTIONAL MATCH (u:User)-[:MADE]->(c)
OPTIONAL MATCH (c)-[:ON]->(r:Route)
WITH c, u, r
OPTIONAL MATCH (b:User)
WHERE b.id = c.undoneBy
RETURN properties(c) AS c, u.name AS actorName, b.name AS undoneByName, r.name AS routeName, r.version AS routeVersion
ORDER BY c.createdAt DESC
