// Every trip with at least one member, for the daily reminders job. A trip that was put away sends nothing.
MATCH (:User)-[:MEMBER_OF]->(t:Trip)
WHERE t.archivedAt IS NULL
RETURN DISTINCT t.id AS id, t.name AS name
ORDER BY id
