// Photos and clips found for an activity (JSON), and what they were looked up from (key), so a change looks again.
MERGE (m:MediaCache {id: $id})
SET m.items = $items, m.fetchedAt = $now, m.key = $key, m.ttlDays = $ttlDays
RETURN m.id AS id
