MATCH (t:Todo {id: $id})
SET t += $props
RETURN properties(t) AS t
