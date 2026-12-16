// Whose address this is: username@ the inbox domain.
MATCH (u:User {username: $username})
RETURN u.id AS id, u.name AS name, u.email AS email, u.username AS username
