// A member's link code for a trip's Instagram account.
MATCH (:User {id: $userId})-[c:INSTAGRAM_CODE]->(:Trip {id: $tripId})
RETURN c.code AS code
