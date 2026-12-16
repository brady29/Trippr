// One booking record with who made it.
MATCH (u:User)-[:BOOKED]->(b:Booking {id: $id})
RETURN properties(b) AS b, u.id AS userId, u.name AS userName
