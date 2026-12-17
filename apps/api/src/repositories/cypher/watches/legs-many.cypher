// The watches on these flight legs, for the snapshot job.
UNWIND $ids AS legId
MATCH (u:User)-[w:WATCHES]->(:Leg {id: legId})
RETURN legId AS id, u.id AS userId, u.name AS name, w.threshold AS threshold, w.targetCad AS targetCad, w.since AS since,
       w.baselineCad AS baselineCad, w.lastAlertCad AS lastAlertCad
