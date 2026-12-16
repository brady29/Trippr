// Remember the price the last notice was about, so the same low isn't sent again.
MATCH (:User {id: $userId})-[w:WATCHES]->(:Area {id: $id})
SET w.lastAlertCad = $priceCad
