// Everyone on a trip with their taste quiz (JSON or null). The service decides what each reader may see.
MATCH (u:User)-[:MEMBER_OF]->(:Trip {id: $tripId})
RETURN u.id AS id, u.name AS name, u.tasteJson AS json
ORDER BY u.name, u.id
