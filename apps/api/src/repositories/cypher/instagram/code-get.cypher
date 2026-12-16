// A member's link code for a trip's Instagram account, while it is still good (made since $since).
MATCH (:User {id: $userId})-[c:INSTAGRAM_CODE]->(:Trip {id: $tripId})
WHERE c.at >= $since
RETURN c.code AS code
