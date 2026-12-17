MATCH (m:Message {id: $id})
SET m += $props
RETURN properties(m) AS m
