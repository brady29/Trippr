// The access token in use, kept here once refreshed. $fingerprint is a hash of the token set on the server:
// when someone sets a new one there, the stored token no longer matches and the server's is used.
MATCH (b:InstagramBot {id: 'bot', fingerprint: $fingerprint})
RETURN b.token AS token, b.refreshedAt AS refreshedAt
