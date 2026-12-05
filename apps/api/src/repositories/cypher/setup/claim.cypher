// Starts a setup run only if none is running: FalkorDB has no transactions, so the state check and the write are
// one statement. Returns nothing when another run holds it.
MATCH (t:Trip {id: $tripId})
WHERE coalesce(t.setupState, 'none') <> 'running' OR coalesce(t.setupAt, '') < $staleBefore
SET t.setupState = 'running', t.setupError = null, t.setupAt = $now
RETURN t.id AS id
