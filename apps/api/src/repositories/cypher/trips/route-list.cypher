// The trip's routes by age, without their stops: enough to name them and tell which is current.
MATCH (:Trip {id: $tripId})-[:HAS_ROUTE]->(r:Route)
RETURN r.id AS id, r.name AS name, r.isCurrent AS isCurrent
ORDER BY r.createdAt
