// Claims a change set for one undo, before any of it runs, so two undos at once can't both run it. A claim older than
// $staleBefore (an undo that crashed part way) can be taken over.
MATCH (c:ChangeSet {id: $id})
// Neo4j reads without locks: writing first locks c, so two writers at once see each other in the check below.
SET c._lock = true
REMOVE c._lock
WITH *
WHERE c.undoneAt IS NULL AND (c.undoingAt IS NULL OR c.undoingAt < $staleBefore)
SET c.undoingAt = $now
RETURN c.id AS id
