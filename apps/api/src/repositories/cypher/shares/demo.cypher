// The demo's listed share, if it was made already.
MATCH (s:Share {demo: true})-[:OF]->(:Route)
WHERE s.revokedAt IS NULL
RETURN s.slug AS slug, s.tripId AS tripId
LIMIT 1
