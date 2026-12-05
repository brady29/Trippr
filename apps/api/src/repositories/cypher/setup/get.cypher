// Trip setup's saved answers, its state and the last result (both JSON).
MATCH (t:Trip {id: $tripId})
RETURN t.setupAnswers AS answers, t.setupState AS state, t.setupResult AS result, t.setupError AS error
