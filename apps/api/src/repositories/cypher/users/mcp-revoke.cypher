MATCH (u:User {id: $id})
SET u.mcpGen = coalesce(u.mcpGen, 0) + 1
RETURN u.mcpGen AS gen
