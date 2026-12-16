MATCH (r:GuideReport)-[:ON]->(:Guide {id: $id})
DETACH DELETE r
