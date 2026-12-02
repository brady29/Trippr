MATCH (e:Expense {id: $id})
DETACH DELETE e
