// Give a user the username they chose, unless someone else has it (then nothing comes back).
// The unique constraint on User.username catches two people choosing the same one at once.
MATCH (u:User {id: $id})
OPTIONAL MATCH (other:User {username: $username})
WITH u, other
WHERE other IS NULL OR other.id = u.id
SET u.username = $username
RETURN u.id AS id, u.name AS name, u.email AS email, u.username AS username
