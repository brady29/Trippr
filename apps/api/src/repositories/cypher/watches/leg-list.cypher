// Everyone watching a flight leg, earliest first.
MATCH (u:User)-[w:WATCHES]->(:Leg {id: $id})
RETURN u.id AS userId, u.name AS name, w.threshold AS threshold, w.targetCad AS targetCad, w.since AS since,
       w.baselineCad AS baselineCad, w.lastAlertCad AS lastAlertCad
ORDER BY since, userId
