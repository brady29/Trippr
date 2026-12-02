MATCH (e:Expense {id: $id})-[:FOR]->(t:Trip)
RETURN properties(e) AS e, t.id AS tripId
