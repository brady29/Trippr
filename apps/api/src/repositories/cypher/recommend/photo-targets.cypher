// Every visible, listed activity of every trip (or one), grouped by trip: what the photo-embedding job covers.
MATCH (a:Activity)-[:FOR]->(t:Trip)
WHERE ($tripId IS NULL OR t.id = $tripId)
  AND coalesce(a.hidden, false) = false AND coalesce(a.listed, true) = true
WITH t, a ORDER BY a.id
RETURN t.id AS tripId, collect(a.id) AS activityIds
ORDER BY tripId
