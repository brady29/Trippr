// A member's devices with notifications on (browsers, and the native app's tokens), newest first. Subscriptions
// stored before native push have no kind: they are browsers.
MATCH (:User {id: $userId})-[:PUSH_TO]->(s:PushSubscription)
RETURN s.endpoint AS endpoint, s.p256dh AS p256dh, s.auth AS auth, s.createdAt AS createdAt, coalesce(s.kind, 'web') AS kind
ORDER BY s.createdAt DESC
