// Lets go of an undo claim when the undo didn't happen, so it can be tried again.
MATCH (c:ChangeSet {id: $id})
WHERE c.undoneAt IS NULL
SET c.undoingAt = null
RETURN c.id AS id
