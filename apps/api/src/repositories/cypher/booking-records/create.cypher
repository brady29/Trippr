// A booking made through the booking provider (spec feature 3, step 2): (:User)-[:BOOKED]->(:Booking)-[:FOR]->(:Trip).
// It starts pending; the provider's webhook settles it. Deleting the trip deletes it (it hangs off the trip by FOR).
MATCH (u:User {id: $userId}), (trip:Trip {id: $tripId})
CREATE (u)-[:BOOKED]->(b:Booking)
CREATE (b)-[:FOR]->(trip)
SET b += $props
RETURN b.id AS id
