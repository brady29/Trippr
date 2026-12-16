MATCH (u:User {id: $userId})
SET u.tasteJson = $json
RETURN u.tasteJson AS json
