// Give the trip a new address, unless another trip or a person (whose username is their address) has it; then
// nothing comes back. The unique constraint on Trip.inboxHandle catches two trips taking the same one at once.
MATCH (t:Trip {id: $tripId})
OPTIONAL MATCH (other:Trip {inboxHandle: $handle})
OPTIONAL MATCH (u:User {username: $handle})
WITH t, other, u
WHERE (other IS NULL OR other.id = t.id) AND u IS NULL
SET t.inboxHandle = $handle
RETURN t.inboxHandle AS handle
