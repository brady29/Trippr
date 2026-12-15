// The push service says this subscription is gone (404 or 410): forget it, whoever it belonged to.
MATCH (s:PushSubscription {endpoint: $endpoint})
DETACH DELETE s
