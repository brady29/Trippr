// The trip's handle, made the first time it's asked for. A handle the trip already has is kept, so two people
// opening a new trip's inbox at once both get the same address. Writing to the trip first locks it (FalkorDB runs
// writes one at a time anyway; on Neo4j the second waits and then reads the first one's handle).
// Nothing comes back when the trip has no handle and another trip or a person (as their username) has $handle.
MATCH (t:Trip {id: $tripId})
SET t.inboxHandleLock = true
REMOVE t.inboxHandleLock
WITH t
OPTIONAL MATCH (other:Trip {inboxHandle: $handle})
OPTIONAL MATCH (u:User {username: $handle})
WITH t, other, u
WHERE t.inboxHandle IS NOT NULL OR (other IS NULL AND u IS NULL)
SET t.inboxHandle = coalesce(t.inboxHandle, $handle)
RETURN t.inboxHandle AS handle
