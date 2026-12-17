// Whether each of these change sets was undone (for the agent's change cards).
MATCH (c:ChangeSet)
WHERE c.id IN $ids
RETURN c.id AS id, c.undoneAt AS undoneAt
