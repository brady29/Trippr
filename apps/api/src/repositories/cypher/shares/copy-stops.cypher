// A copied trip's route: the shared route's stops, nights and arrive modes, on the new trip's empty first route.
MATCH (r:Route {id: $routeId})
SET r.name = $name, r.version = coalesce(r.version, 0) + 1
WITH r
UNWIND $stops AS st
MATCH (c:City {code: st.cityCode})
CREATE (r)-[:HAS_STOP]->(s:Stop {id: st.id, order: st.order, nights: st.nights, arriveMode: st.arriveMode})
CREATE (s)-[:AT]->(c)
RETURN count(s) AS stops
