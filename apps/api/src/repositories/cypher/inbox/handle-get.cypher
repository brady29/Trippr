// The first half of the trip's own address: handle@ the inbox domain.
MATCH (t:Trip {id: $tripId})
RETURN t.inboxHandle AS handle
