// Which trip an address belongs to.
MATCH (t:Trip {inboxHandle: $handle})
RETURN t.id AS tripId, t.name AS name
