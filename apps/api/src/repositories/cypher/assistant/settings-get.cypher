// A member's own agent settings (on the User: they apply on every trip).
MATCH (u:User {id: $userId})
RETURN u.assistantAskFirst AS askFirst
