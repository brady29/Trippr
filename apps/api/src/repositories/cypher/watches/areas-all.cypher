// Every watch on an area's typical stay price, by members still on the area's trip.
MATCH (u:User)-[w:WATCHES]->(a:Area)-[:FOR]->(t:Trip)
MATCH (u)-[:MEMBER_OF]->(t)
MATCH (a)-[:IN]->(c:City)
RETURN a.id AS id, a.name AS areaName, c.code AS cityCode, t.id AS tripId, u.id AS userId, u.name AS name, w.threshold AS threshold,
       w.targetCad AS targetCad, w.since AS since, w.baselineCad AS baselineCad, w.lastAlertCad AS lastAlertCad
ORDER BY id, userId
