// One expense or payment, owned by its trip.
MATCH (t:Trip {id: $tripId})
CREATE (e:Expense)-[:FOR]->(t)
SET e += $props
RETURN properties(e) AS e
