// One change set, who made it, who undid it, and its route as it is now.
MATCH (c:ChangeSet {id: $id})
OPTIONAL MATCH (u:User)-[:MADE]->(c)
OPTIONAL MATCH (c)-[:ON]->(r:Route)
WITH c, u, r
OPTIONAL MATCH (b:User)
WHERE b.id = c.undoneBy
RETURN properties(c) AS c, u.name AS actorName, b.name AS undoneByName, r.name AS routeName, r.version AS routeVersion
