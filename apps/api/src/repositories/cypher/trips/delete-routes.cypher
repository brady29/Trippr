// Deleting a trip, step 1: its routes, with their stops, the tickets into them and the tickets home.
MATCH (:Trip {id: $tripId})-[:HAS_ROUTE]->(r:Route)
OPTIONAL MATCH (r)-[:HAS_STOP]->(s:Stop)
OPTIONAL MATCH (s)-[:ARRIVES_VIA]->(l:Leg)
OPTIONAL MATCH (r)-[:RETURNS_VIA]->(h:Leg)
WITH collect(DISTINCT r) AS routes, collect(DISTINCT s) AS stops, collect(DISTINCT l) AS legs, collect(DISTINCT h) AS home
FOREACH (x IN legs | DETACH DELETE x)
FOREACH (x IN home | DETACH DELETE x)
FOREACH (x IN stops | DETACH DELETE x)
FOREACH (x IN routes | DETACH DELETE x)
