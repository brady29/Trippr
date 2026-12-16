// Stop an Instagram account feeding a trip ($tripId null: whatever trip it feeds, as "unlink" in the chat does).
MATCH (a:InstagramUser {igsid: $igsid})-[:FEEDS]->(t:Trip)
WHERE $tripId IS NULL OR t.id = $tripId
WITH a LIMIT 1
DETACH DELETE a
RETURN 1 AS ok
