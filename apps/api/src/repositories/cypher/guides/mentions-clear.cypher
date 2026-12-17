MATCH (:Guide {id: $id})-[r:MENTIONS]->(:Activity)
DELETE r
