// The best role the member has on any trip this activity is in (a catalogue place can be in several).
MATCH (:Activity {id: $activityId})-[:FOR]->(t:Trip)<-[m:MEMBER_OF]-(:User {id: $userId})
RETURN t.id AS tripId, m.role AS role
