// Deletes a guest account with its agent threads and browsers. Trips are deleted (or kept) before this.
MATCH (g:User {id: $guestId})
WHERE g.guest = true
OPTIONAL MATCH (g)-[:ASKED]->(th:AssistantThread)
WITH g, collect(DISTINCT th) AS threads
OPTIONAL MATCH (g)-[:PUSH_TO]->(p:PushSubscription)
WITH g, threads, collect(DISTINCT p) AS browsers
FOREACH (n IN threads + browsers | DETACH DELETE n)
DETACH DELETE g
RETURN 1 AS ok
