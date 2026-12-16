// Pinned places of this trip in a box around a point, closest first by a flat approximation (the caller measures
// the real distance). Hidden activities and catalogue places the latest bundle no longer lists are left out.
// The point is a parameter only: it is never written anywhere.
MATCH (a:Activity)-[:FOR]->(:Trip {id: $tripId})
WHERE a.lat >= $south AND a.lat <= $north AND a.lon >= $west AND a.lon <= $east
  AND coalesce(a.hidden, false) = false
  AND (coalesce(a.catalogue, false) = false OR coalesce(a.listed, true) = true)
WITH a, (a.lat - $lat) * (a.lat - $lat) + (a.lon - $lon) * (a.lon - $lon) * $lonScale AS d2
RETURN a.id AS id, a.lat AS lat, a.lon AS lon
ORDER BY d2 ASC, a.id ASC
LIMIT $cap
