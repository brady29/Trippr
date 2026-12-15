// The access token in use, kept here once refreshed (encrypted with a key from the app secret, so a backup or an
// export holds only ciphertext). $fingerprint is a hash of the token set on the server: when someone sets a new one
// there, the stored token no longer matches and the server's is used.
MATCH (b:InstagramBot {id: 'bot', fingerprint: $fingerprint})
RETURN b.token AS token, b.refreshedAt AS refreshedAt, b.expiresAt AS expiresAt
