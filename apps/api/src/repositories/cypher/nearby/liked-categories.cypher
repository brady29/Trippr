// The categories of the places this member voted up in this trip, for "You liked other cafes".
MATCH (:User {id: $userId})-[v:VOTED]->(a:Activity)-[:FOR]->(:Trip {id: $tripId})
WHERE v.value > 0 AND a.category IS NOT NULL
RETURN a.category AS category, count(a) AS n
