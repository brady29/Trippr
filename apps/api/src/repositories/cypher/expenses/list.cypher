// Every expense and payment of a trip, newest first.
MATCH (e:Expense)-[:FOR]->(:Trip {id: $tripId})
RETURN properties(e) AS e
ORDER BY e.date DESC, e.createdAt DESC
