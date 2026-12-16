MATCH (:User {id: $userId})-[s:SAVED]->(:Activity {id: $activityId})
DELETE s
