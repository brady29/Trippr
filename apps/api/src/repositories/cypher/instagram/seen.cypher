// Each message id is handled once. A message is claimed when it arrives (kept with the event, so it can be handled
// again) and marked done once handled. One claimed before $stale and not done was cut off part way (the instance
// stopped): it can be claimed again, up to $maxTries tries in all.
MERGE (m:InstagramMessage {mid: $mid})
ON CREATE SET m.at = $now, m.done = false, m.tries = 0, m.event = $event, m.accountId = $accountId, m.fresh = true
ON MATCH SET m.fresh = (coalesce(m.done, true) = false AND coalesce(m.claimedAt, m.at) < $stale AND coalesce(m.tries, 0) < $maxTries)
SET m.claimedAt = CASE WHEN m.fresh THEN $now ELSE coalesce(m.claimedAt, m.at) END,
    m.tries = CASE WHEN m.fresh THEN coalesce(m.tries, 0) + 1 ELSE m.tries END
RETURN m.fresh AS fresh
