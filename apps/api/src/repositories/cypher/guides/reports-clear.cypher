MATCH (r:GuideReport)-[:ON]->(:Guide {id: $id})
SET r.cleared = true
