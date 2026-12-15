// Deletes a trip outright: its routes with their stops and tickets, the ideas (with their comments) and
// neighbourhoods made for it, and the trip with its memberships. Used to take back a new trip whose first route
// couldn't be laid out, before anyone heard of it.
MATCH (t:Trip {id: $tripId})
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(r:Route)
OPTIONAL MATCH (r)-[:HAS_STOP]->(s:Stop)
OPTIONAL MATCH (s)-[:ARRIVES_VIA]->(l:Leg)
OPTIONAL MATCH (r)-[:RETURNS_VIA]->(h:Leg)
WITH t, collect(DISTINCT r) AS routes, collect(DISTINCT s) AS stops, collect(DISTINCT l) + collect(DISTINCT h) AS legs
OPTIONAL MATCH (a:Activity)-[:FOR]->(t)
OPTIONAL MATCH (cm:Comment)-[:ON]->(a)
WITH t, routes, stops, legs, collect(DISTINCT a) AS ideas, collect(DISTINCT cm) AS comments
OPTIONAL MATCH (ar:Area)-[:FOR]->(t)
WITH t, routes, stops, legs, ideas, comments, collect(DISTINCT ar) AS areas
FOREACH (x IN comments | DETACH DELETE x)
FOREACH (x IN ideas | DETACH DELETE x)
FOREACH (x IN areas | DETACH DELETE x)
FOREACH (x IN legs | DETACH DELETE x)
FOREACH (x IN stops | DETACH DELETE x)
FOREACH (x IN routes | DETACH DELETE x)
DETACH DELETE t
