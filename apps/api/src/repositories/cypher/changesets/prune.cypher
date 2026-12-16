// Forgets change sets made before $before (the reminders job keeps 30 days).
// left() keeps FalkorDB off the createdAt index: a range scan of that index on a string matches everything.
MATCH (c:ChangeSet)
WHERE left(c.createdAt, 10) < $before
WITH c, c.id AS id
DETACH DELETE c
RETURN count(id) AS deleted
