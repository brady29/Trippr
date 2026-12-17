// Everyone watching a area's typical stay price, earliest first.
MATCH (u:User)-[w:WATCHES]->(:Area {id: $id})
RETURN u.id AS userId, u.name AS name, w.threshold AS threshold, w.targetCad AS targetCad, w.since AS since,
       w.baselineCad AS baselineCad, w.lastAlertCad AS lastAlertCad
ORDER BY since, userId
