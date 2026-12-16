// A guest's agent threads, one per trip.
MATCH (:User {id: $guestId})-[:ASKED]->(t:AssistantThread)
RETURN t.id AS id, t.tripId AS tripId
