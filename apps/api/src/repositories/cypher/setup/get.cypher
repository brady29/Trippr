// Trip setup's saved answers, its state, the last result (JSON), and the current run's id, deadline, steps and draft
// (JSON).
MATCH (t:Trip {id: $tripId})
RETURN t.setupAnswers AS answers, t.setupState AS state, t.setupResult AS result, t.setupError AS error,
       t.setupRun AS run, t.setupDeadline AS deadline, t.setupSteps AS steps, t.setupDraft AS draft
