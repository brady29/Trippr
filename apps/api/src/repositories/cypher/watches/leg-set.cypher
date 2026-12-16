// Start or change a member's watch on a flight leg. When it changes, the start time and starting price stay as they were.
MATCH (u:User {id: $userId}), (x:Leg {id: $id})
MERGE (u)-[w:WATCHES]->(x)
ON CREATE SET w.since = $now, w.baselineCad = $baselineCad
SET w.threshold = $threshold, w.targetCad = $targetCad, w.lastAlertCad = null
RETURN w.since AS since
