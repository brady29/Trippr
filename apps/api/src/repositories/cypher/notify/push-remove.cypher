// A member turns notifications off on one browser.
MATCH (:User {id: $userId})-[:PUSH_TO]->(s:PushSubscription {endpoint: $endpoint})
DETACH DELETE s
