// How a run ended: done (with its result) or failed (with the error), and its last steps. Written only while it is
// still the trip's current run, so a late run can't overwrite a newer one. The last result stays unless given.
MATCH (t:Trip {id: $tripId})
// Neo4j reads without locks: writing first locks t, so two writers at once see each other in the check below.
SET t._lock = true
REMOVE t._lock
WITH *
WHERE t.setupRun = $runId
SET t.setupState = $state,
    t.setupResult = coalesce($result, t.setupResult),
    t.setupError = $error,
    t.setupSteps = $steps,
    t.setupAt = $now
RETURN t.id AS id
