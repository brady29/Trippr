// Optimistic: only when nobody changed it since `version` was read.
MATCH (e:Expense {id: $id})
// Neo4j reads without locks: writing first locks e, so two writers at once see each other in the check below.
SET e._lock = true
REMOVE e._lock
WITH *
WHERE e.version = $version
SET e += $props, e.version = e.version + 1
RETURN properties(e) AS e
