// Guests not seen since $before (unclaimed guests are deleted 30 days after their last visit).
MATCH (g:User)
WHERE g.guest = true AND coalesce(g.lastSeenAt, g.createdAt, '') < $before
RETURN g.id AS id
ORDER BY id
LIMIT $limit
