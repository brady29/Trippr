// A trip's booking records, newest first.
MATCH (u:User)-[:BOOKED]->(b:Booking)-[:FOR]->(:Trip {id: $tripId})
WITH u, b
ORDER BY b.createdAt DESC
LIMIT 500
RETURN properties(b) AS b, u.id AS userId, u.name AS userName
