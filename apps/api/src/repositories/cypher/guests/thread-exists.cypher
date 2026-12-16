MATCH (t:AssistantThread {id: $id})
RETURN count(t) AS n
