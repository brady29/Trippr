// Keep a refreshed access token (encrypted), tied to the server's token it came from, with when it runs out.
MERGE (b:InstagramBot {id: 'bot'})
SET b.fingerprint = $fingerprint, b.token = $token, b.refreshedAt = $now, b.expiresAt = $expiresAt
RETURN b.refreshedAt AS refreshedAt
