MATCH (c:ClimateCache)
WHERE c.id IN $ids
RETURN c.id AS id, c.months AS months, c.key AS key, c.fetchedAt AS fetchedAt
