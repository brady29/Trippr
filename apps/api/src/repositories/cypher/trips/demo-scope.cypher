// The public demo account may only ever be on the made-up sample trip: drop it from every other trip.
MATCH (:User {id: $userId})-[m:MEMBER_OF]->(t:Trip)
WHERE t.id <> $tripId OR coalesce(t.sample, false) = false
DELETE m
