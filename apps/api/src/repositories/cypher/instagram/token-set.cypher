// Keep a refreshed access token, tied to the server's token it came from.
MERGE (b:InstagramBot {id: 'bot'})
SET b.fingerprint = $fingerprint, b.token = $token, b.refreshedAt = $now
RETURN b.refreshedAt AS refreshedAt
