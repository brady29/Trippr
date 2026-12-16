// One AI usage counter for one UTC day.
MATCH (u:Usage {id: $id})
RETURN u.calls AS calls, u.inputTokens AS inputTokens, u.outputTokens AS outputTokens, u.costMicros AS costMicros
