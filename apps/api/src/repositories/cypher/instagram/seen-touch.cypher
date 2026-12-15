// A message is still being handled: keep its claim fresh, so nothing else picks it up as cut off.
MATCH (m:InstagramMessage {mid: $mid})
WHERE m.done = false
SET m.claimedAt = $now
RETURN m.mid AS mid
