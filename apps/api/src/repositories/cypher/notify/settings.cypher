// A member's notification settings (JSON over the defaults) and email address.
MATCH (u:User {id: $userId})
RETURN u.notifyJson AS json, u.email AS email
