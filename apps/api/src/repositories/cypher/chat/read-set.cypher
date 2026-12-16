// A member has read the trip's chat up to $at (never moves back).
MATCH (u:User {id: $userId})-[:MEMBER_OF]->(t:Trip {id: $tripId})
MERGE (u)-[r:READ_UP_TO]->(t)
SET r.at = CASE WHEN r.at IS NULL OR r.at < $at THEN $at ELSE r.at END
RETURN r.at AS at
