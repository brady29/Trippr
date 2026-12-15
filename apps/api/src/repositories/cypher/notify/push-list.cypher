// A member's browsers with notifications on, newest first.
MATCH (:User {id: $userId})-[:PUSH_TO]->(s:PushSubscription)
RETURN s.endpoint AS endpoint, s.p256dh AS p256dh, s.auth AS auth, s.createdAt AS createdAt
ORDER BY s.createdAt DESC
