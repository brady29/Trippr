// Browsers the guest turned notifications on in.
MATCH (g:User {id: $guestId})-[r:PUSH_TO]->(p:PushSubscription)
MATCH (u:User {id: $userId})
MERGE (u)-[:PUSH_TO]->(p)
DELETE r
RETURN count(*) AS n
