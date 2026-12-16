// To-dos given to or ticked by the guest. doneBy is a JSON list of ids.
MATCH (t:Todo)
WHERE t.assignee = $guestId OR t.completedBy = $guestId OR t.doneBy CONTAINS $guestQuoted
SET t.assignee = CASE WHEN t.assignee = $guestId THEN $userId ELSE t.assignee END,
    t.completedBy = CASE WHEN t.completedBy = $guestId THEN $userId ELSE t.completedBy END,
    t.doneBy = replace(t.doneBy, $guestQuoted, $userQuoted)
RETURN count(t) AS n
