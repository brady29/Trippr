// Marks a change set undone, once, with the route version the undo left (so the change before it can be undone next).
MATCH (c:ChangeSet {id: $id})
// Neo4j reads without locks: writing first locks c, so two writers at once see each other in the check below.
SET c._lock = true
REMOVE c._lock
WITH *
WHERE c.undoneAt IS NULL
SET c.undoneAt = $now, c.undoneBy = $userId, c.undoneVersion = $version, c.undoingAt = null
RETURN c.id AS id
