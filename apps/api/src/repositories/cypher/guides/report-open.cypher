// Whether this person already has an open report on this guide.
MATCH (:User {id: $userId})-[:REPORTED]->(r:GuideReport)-[:ON]->(:Guide {id: $guideId})
WHERE coalesce(r.cleared, false) = false
RETURN count(r) AS n
