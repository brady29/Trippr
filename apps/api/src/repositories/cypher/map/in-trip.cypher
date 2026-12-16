// Whether an activity is already in a trip (a catalogue place shared by several trips, or the trip's own idea).
MATCH (a:Activity {id: $activityId})-[:FOR]->(:Trip {id: $tripId})
RETURN a.id AS id
