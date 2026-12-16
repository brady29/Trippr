// The made-up demo trip. Like the main seeded trip, its fields are set only on creation; `sample` marks it as the one
// trip the public demo account may open.
MERGE (t:Trip {id: $id})
ON CREATE SET t.name = $name, t.startDate = $startDate, t.homeCity = $homeCity, t.travellers = $travellers, t.createdAt = $now
SET t.sample = true
RETURN t.createdAt = $now AS created
