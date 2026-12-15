// The trip an Instagram account feeds, and the member it was linked as with their role now.
MATCH (a:InstagramUser {igsid: $igsid})-[:FEEDS]->(t:Trip)
OPTIONAL MATCH (a)-[:LINKED_BY]->(u:User)
OPTIONAL MATCH (u)-[m:MEMBER_OF]->(t)
RETURN t.id AS tripId, t.name AS tripName, u.id AS userId, u.name AS userName, m.role AS role, a.username AS username, a.name AS name
LIMIT 1
