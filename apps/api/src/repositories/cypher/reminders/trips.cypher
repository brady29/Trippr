// Every trip with at least one member, for the daily reminders job.
MATCH (:User)-[:MEMBER_OF]->(t:Trip)
RETURN DISTINCT t.id AS id, t.name AS name
ORDER BY id
