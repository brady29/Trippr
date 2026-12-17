// Stop a member's watch on a area's typical stay price.
MATCH (:User {id: $userId})-[w:WATCHES]->(:Area {id: $id})
DELETE w
