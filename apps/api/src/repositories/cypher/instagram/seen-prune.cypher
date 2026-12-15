// Forget message ids older than Meta's retry window.
MATCH (m:InstagramMessage)
WHERE m.at < $before
WITH m LIMIT 500
DELETE m
RETURN count(*) AS pruned
