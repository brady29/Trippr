// A run's progress steps (JSON), written only while it is still the trip's current run.
MATCH (t:Trip {id: $tripId})
// Neo4j reads without locks: writing first locks t, so two writers at once see each other in the check below.
SET t._lock = true
REMOVE t._lock
WITH *
WHERE t.setupRun = $runId
SET t.setupSteps = $steps
RETURN t.id AS id
