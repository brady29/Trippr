// The first price known after a watch started becomes its starting price.
MATCH (:User {id: $userId})-[w:WATCHES]->(:Area {id: $id})
WHERE w.baselineCad IS NULL
SET w.baselineCad = $priceCad
