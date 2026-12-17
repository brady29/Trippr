// A new guest account (spec feature 2).
CREATE (u:User {id: $id, name: $name, guest: true, createdAt: $now, lastSeenAt: $now})
RETURN u.id AS id, u.name AS name, u.email AS email, u.guest AS guest, u.createdAt AS createdAt
