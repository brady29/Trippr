// Point an Instagram account at a trip, as a member. An account feeds one trip at a time.
MATCH (t:Trip {id: $tripId}), (u:User {id: $userId})
MERGE (a:InstagramUser {igsid: $igsid})
SET a.username = $username, a.name = $name, a.linkedAt = $now
WITH a, t, u
OPTIONAL MATCH (a)-[old]->()
WITH a, t, u, collect(old) AS olds
FOREACH (r IN olds | DELETE r)
CREATE (a)-[:FEEDS]->(t)
CREATE (a)-[:LINKED_BY]->(u)
RETURN a.igsid AS igsid
