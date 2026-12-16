// Claims a change set for one undo, before any of it runs, so two undos at once can't both run it. A claim older than
// $staleBefore (an undo that crashed part way) can be taken over.
MATCH (c:ChangeSet {id: $id})
WHERE c.undoneAt IS NULL AND (c.undoingAt IS NULL OR c.undoingAt < $staleBefore)
SET c.undoingAt = $now
RETURN c.id AS id
