// Map a verified sign-in token to a User node, creating it on first sign-in. lastSeenAt is when the API last saw
// them (at most every few minutes), which is how unclaimed guests are found for cleanup.
// 'Traveller' is PLACEHOLDER_NAME in @gadaboo/contracts: the app greets nobody by it, so change both together.
MERGE (u:User {id: $id})
ON CREATE SET u.name = coalesce($name, 'Traveller'), u.email = $email, u.createdAt = $now, u.guest = CASE WHEN $guest THEN true ELSE null END
ON MATCH SET u.name = coalesce($name, u.name), u.email = coalesce($email, u.email)
SET u.lastSeenAt = $now
RETURN u.id AS id, u.name AS name, u.email AS email, u.username AS username, u.guest AS guest, u.createdAt AS createdAt
