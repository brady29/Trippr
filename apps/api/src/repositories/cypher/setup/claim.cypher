// Starts a setup run only if none is going: FalkorDB has no transactions, so the check and the write are one
// statement. A run that says running but is past its deadline stopped (its instance went away), so it can be
// taken over. Sets the new run's id, deadline and fresh steps (and clears the last run's draft), and the new answers when given. Returns nothing
// when another run holds it.
MATCH (t:Trip {id: $tripId})
// Neo4j reads without locks: writing first locks t, so two writers at once see each other in the check below.
SET t._lock = true
REMOVE t._lock
WITH *
WHERE coalesce(t.setupState, 'none') <> 'running' OR coalesce(t.setupDeadline, '') <= $now
SET t.setupState = 'running',
    t.setupError = null,
    t.setupAt = $now,
    t.setupRun = $runId,
    t.setupDeadline = $deadline,
    t.setupSteps = $steps,
    t.setupDraft = null,
    t.setupAnswers = coalesce($answers, t.setupAnswers)
RETURN t.id AS id
