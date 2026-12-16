// Every trip with at least one member, for the daily reminders job. A trip that was put away sends nothing, and
// neither does the made-up demo trip.
MATCH (:User)-[:MEMBER_OF]->(t:Trip)
WHERE t.archivedAt IS NULL AND coalesce(t.sample, false) = false
RETURN DISTINCT t.id AS id, t.name AS name
ORDER BY id
