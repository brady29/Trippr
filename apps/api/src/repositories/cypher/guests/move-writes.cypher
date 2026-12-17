// Comments (and anything else a guest WROTE) become the account's.
MATCH (g:User {id: $guestId})-[w:WROTE]->(x)
MATCH (u:User {id: $userId})
CREATE (u)-[:WROTE]->(x)
DELETE w
RETURN count(*) AS n
