// A trip's booking records, newest first.
MATCH (u:User)-[:BOOKED]->(b:Booking)-[:FOR]->(:Trip {id: $tripId})
RETURN properties(b) AS b, u.id AS userId, u.name AS userName
ORDER BY b.createdAt DESC
LIMIT 500
