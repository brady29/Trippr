MATCH (u:User {id: $id})
RETURN coalesce(u.mcpGen, 0) AS gen
