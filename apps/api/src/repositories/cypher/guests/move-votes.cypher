// A guest's votes (ideas, areas, hotels) become the account's; where the account voted too, its own vote stays.
MATCH (g:User {id: $guestId})-[v:VOTED]->(x)
MATCH (u:User {id: $userId})
MERGE (u)-[nv:VOTED]->(x)
ON CREATE SET nv.value = v.value, nv.at = v.at
DELETE v
RETURN count(*) AS n
