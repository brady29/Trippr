// Give a user the username they chose, unless someone else has it (then nothing comes back).
// The unique constraint on User.username catches two people choosing the same one at once. A trip's address uses
// the same names (handle@…), so a username a trip has is taken too.
MATCH (u:User {id: $id})
OPTIONAL MATCH (other:User {username: $username})
OPTIONAL MATCH (trip:Trip {inboxHandle: $username})
WITH u, other, trip
WHERE (other IS NULL OR other.id = u.id) AND trip IS NULL
SET u.username = $username
RETURN u.id AS id, u.name AS name, u.email AS email, u.username AS username
