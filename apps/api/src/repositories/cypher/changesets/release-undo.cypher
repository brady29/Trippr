// Lets go of an undo claim when the undo didn't happen, so it can be tried again.
MATCH (c:ChangeSet {id: $id})
// Neo4j reads without locks: writing first locks c, so two writers at once see each other in the check below.
SET c._lock = true
REMOVE c._lock
WITH *
WHERE c.undoneAt IS NULL
SET c.undoingAt = null
RETURN c.id AS id
