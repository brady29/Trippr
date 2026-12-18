// The first price known after a watch started becomes its starting price.
MATCH (:User {id: $userId})-[w:WATCHES]->(:Area {id: $id})
// Neo4j reads without locks: writing first locks w, so two writers at once see each other in the check below.
SET w._lock = true
REMOVE w._lock
WITH *
WHERE w.baselineCad IS NULL
SET w.baselineCad = $priceCad
