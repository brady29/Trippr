MATCH (m:MediaCache)
WHERE m.id IN $ids
RETURN m.id AS id, m.items AS items, m.fetchedAt AS fetchedAt, m.key AS key, m.ttlDays AS ttlDays
