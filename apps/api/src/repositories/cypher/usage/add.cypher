// Adds to one AI usage counter for one UTC day, creating it on the first call.
MERGE (u:Usage {id: $id})
  ON CREATE SET u.key = $key, u.day = $day, u.calls = 0, u.inputTokens = 0, u.outputTokens = 0, u.costMicros = 0
SET u.calls = u.calls + $calls,
    u.inputTokens = u.inputTokens + $inputTokens,
    u.outputTokens = u.outputTokens + $outputTokens,
    u.costMicros = u.costMicros + $costMicros
RETURN u.calls AS calls, u.inputTokens AS inputTokens, u.outputTokens AS outputTokens, u.costMicros AS costMicros
