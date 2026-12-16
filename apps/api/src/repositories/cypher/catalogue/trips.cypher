// The trips whose activity library the load job can add places to. Never the made-up demo trip.
MATCH (t:Trip)
WHERE coalesce(t.sample, false) = false
RETURN t.id AS id, t.name AS name
ORDER BY t.createdAt, t.id
