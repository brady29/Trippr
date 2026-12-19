// A run's first route (JSON), written only while it is still the trip's current run. A new claim clears it.
MATCH (t:Trip {id: $tripId})
// Neo4j reads without locks: writing first locks t, so two writers at once see each other in the check below.
SET t._lock = true
REMOVE t._lock
WITH *
WHERE t.setupRun = $runId
SET t.setupDraft = $draft
RETURN t.id AS id
