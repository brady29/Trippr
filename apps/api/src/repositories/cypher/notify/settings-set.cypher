MATCH (u:User {id: $userId})
SET u.notifyJson = $json
RETURN u.notifyJson AS json
