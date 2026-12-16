// Stop a member's watch on a flight leg.
MATCH (:User {id: $userId})-[w:WATCHES]->(:Leg {id: $id})
DELETE w
