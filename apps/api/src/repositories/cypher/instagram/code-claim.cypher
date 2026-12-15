// Use an Instagram link code: it is replaced by $next in the same step, so it links one account only. Codes made
// before $since have run out. Setting `claiming` first takes the lock, and the code is read again under it, so two
// messages with the same code at once can't both have it.
MATCH (u:User)-[c:INSTAGRAM_CODE {code: $code}]->(t:Trip)
WHERE c.at >= $since
SET c.claiming = true
WITH u, c, t
WHERE c.code = $code
SET c.code = $next, c.at = $now
REMOVE c.claiming
WITH u, t
OPTIONAL MATCH (u)-[m:MEMBER_OF]->(t)
RETURN t.id AS tripId, t.name AS tripName, u.id AS userId, u.name AS userName, m.role AS role
LIMIT 1
