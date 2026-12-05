// The cities one of the trip's routes stops in, for the Activities page's "on the route" view. A route of
// another trip matches nothing.
MATCH (:Trip {id: $tripId})-[:HAS_ROUTE]->(:Route {id: $routeId})-[:HAS_STOP]->(:Stop)-[:AT]->(c:City)
RETURN DISTINCT c.code AS code
