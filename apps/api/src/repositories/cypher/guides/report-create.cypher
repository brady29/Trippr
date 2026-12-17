MATCH (u:User {id: $userId}), (g:Guide {id: $guideId})
CREATE (r:GuideReport {id: $id, reason: $reason, at: $now, cleared: false})
CREATE (u)-[:REPORTED]->(r)
CREATE (r)-[:ON]->(g)
RETURN r.id AS id
