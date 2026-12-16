// A guest's trips, their role and how many other people are on each.
MATCH (g:User {id: $guestId})-[m:MEMBER_OF]->(t:Trip)
OPTIONAL MATCH (o:User)-[:MEMBER_OF]->(t)
WHERE o.id <> $guestId
RETURN t.id AS id, m.role AS role, count(o) AS others
