MATCH (u:User)-[:REPORTED]->(r:GuideReport)-[:ON]->(:Guide {id: $id})
WHERE coalesce(r.cleared, false) = false
RETURN r.reason AS reason, r.at AS at, u.name AS by
ORDER BY r.at
