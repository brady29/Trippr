MATCH (a:Activity)
WHERE a.id IN $ids
RETURN a.id AS id
