MATCH (:User {id: $userId})-[m:MEMBER_OF]->(:Trip {id: $tripId})
SET m.digestEmail = $on
RETURN m.digestEmail AS on
