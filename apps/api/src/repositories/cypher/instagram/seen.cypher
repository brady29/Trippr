// Meta retries a webhook for up to 36 hours, so each message id is handled once.
MERGE (m:InstagramMessage {mid: $mid})
ON CREATE SET m.at = $now, m.fresh = true
ON MATCH SET m.fresh = false
RETURN m.fresh AS fresh
