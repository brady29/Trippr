// Records a setup run: its state, and the result or the error. Answers stay as they were unless given.
MATCH (t:Trip {id: $tripId})
SET t.setupState = $state,
    t.setupResult = coalesce($result, t.setupResult),
    t.setupError = $error,
    t.setupAnswers = coalesce($answers, t.setupAnswers),
    t.setupAt = $now
RETURN t.id AS id
