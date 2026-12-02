MATCH (t:Todo {id: $id})
DETACH DELETE t
