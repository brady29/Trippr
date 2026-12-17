// Query 1: load a route (the editor's main read). Dates are computed in rules.ts.
MATCH (r:Route {id: $routeId})-[:HAS_STOP]->(s:Stop)-[:AT]->(c:City)-[:IN]->(k:Country)
OPTIONAL MATCH (s)-[p:PLANS]->(a:Activity)
WITH s, c, k, collect(a {.id, .title, .when, .costCad, .cover, day: p.day, startTime: p.startTime, durationMin: p.durationMin}) AS planned
ORDER BY s.order
RETURN collect({
  stop: s {.*},
  city: c {.code, .name, .lat, .lon, .cover, tz: coalesce(c.tz, k.tz), guide: CASE WHEN size([(c)<-[:IN]-(g:Activity) WHERE g.catalogue = true AND g.listed = true AND g.liveSource IS NULL | 1]) > 0 THEN 'full' ELSE 'basic' END},
  country: k {.iso, .name, .visaRule, .color},
  planned: planned
}) AS stops
