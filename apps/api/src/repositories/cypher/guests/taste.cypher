// The guest's taste quiz goes to the account unless it has its own.
MATCH (g:User {id: $guestId}), (u:User {id: $userId})
WITH g, u, u.tasteJson IS NULL AND g.tasteJson IS NOT NULL AS moved
SET u.tasteJson = coalesce(u.tasteJson, g.tasteJson)
RETURN moved
