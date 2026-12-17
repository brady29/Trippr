MATCH (g:Guide {id: $id})
SET g += $props
RETURN g.id AS id
