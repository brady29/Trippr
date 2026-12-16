// Store a browser's push subscription, or the native app's device token (endpoint "fcm:<token>" or "apns:<token>"),
// for a member. One device belongs to one member at a time: whoever signed in on it last.
MATCH (u:User {id: $userId})
MERGE (s:PushSubscription {endpoint: $endpoint})
ON CREATE SET s.createdAt = $now
SET s.p256dh = $p256dh, s.auth = $auth, s.kind = $kind
WITH u, s
OPTIONAL MATCH (:User)-[old:PUSH_TO]->(s)
WITH u, s, collect(old) AS olds
FOREACH (r IN olds | DELETE r)
CREATE (u)-[:PUSH_TO]->(s)
RETURN s.endpoint AS endpoint
