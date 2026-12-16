// Change sets the guest made (spec P2), when there are any.
MATCH (g:User {id: $guestId})-[r:MADE]->(x)
MATCH (u:User {id: $userId})
CREATE (u)-[:MADE]->(x)
SET x.actorId = $userId
DELETE r
RETURN count(*) AS n
