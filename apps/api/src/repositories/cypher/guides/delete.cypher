MATCH (g:Guide {id: $id})
DETACH DELETE g
