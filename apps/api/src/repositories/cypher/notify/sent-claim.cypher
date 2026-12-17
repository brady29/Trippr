// Claim a notice for a member and day; fresh is false when it was already sent (or is being sent).
MERGE (n:NoticeSent {id: $id})
ON CREATE SET n.userId = $userId, n.day = $day, n.claimed = $claim
WITH n, n.claimed = $claim AS fresh
RETURN fresh
