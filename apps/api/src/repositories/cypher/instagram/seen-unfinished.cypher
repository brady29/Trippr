// Messages whose handling was cut off part way (claimed before $stale, never done, tries left), oldest first.
MATCH (m:InstagramMessage)
WHERE m.done = false AND m.claimedAt < $stale AND coalesce(m.tries, 0) < $maxTries AND m.event IS NOT NULL
RETURN m.mid AS mid, m.event AS event, m.accountId AS accountId
ORDER BY m.at
LIMIT 20
