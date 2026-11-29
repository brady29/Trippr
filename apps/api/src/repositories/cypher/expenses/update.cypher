// Optimistic: only when nobody changed it since `version` was read.
MATCH (e:Expense {id: $id})
WHERE e.version = $version
SET e += $props, e.version = e.version + 1
RETURN properties(e) AS e
