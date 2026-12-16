// Counts one more email today from a sender Gadaboo couldn't verify, for the daily limit; returns today's count.
MATCH (u:User {id: $userId})
WITH u, CASE WHEN u.inboundDay = $day THEN coalesce(u.inboundCount, 0) + 1 ELSE 1 END AS n
SET u.inboundDay = $day, u.inboundCount = n
RETURN n AS count
