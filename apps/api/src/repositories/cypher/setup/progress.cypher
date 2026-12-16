// A run's progress steps (JSON), written only while it is still the trip's current run.
MATCH (t:Trip {id: $tripId})
WHERE t.setupRun = $runId
SET t.setupSteps = $steps
RETURN t.id AS id
