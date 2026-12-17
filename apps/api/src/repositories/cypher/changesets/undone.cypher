// Marks a change set undone, once, with the route version the undo left (so the change before it can be undone next).
MATCH (c:ChangeSet {id: $id})
WHERE c.undoneAt IS NULL
SET c.undoneAt = $now, c.undoneBy = $userId, c.undoneVersion = $version, c.undoingAt = null
RETURN c.id AS id
