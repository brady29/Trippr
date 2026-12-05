// A city's monthly climate averages (JSON), and the place and years they were worked out for (key).
MERGE (c:ClimateCache {id: $id})
SET c.months = $months, c.key = $key, c.fetchedAt = $now
RETURN c.id AS id
