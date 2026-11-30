// A member's swipe on an activity: one node per member and activity, the latest direction wins (the vote itself is a
// VOTED edge, set by the vote route). Skips and must dos are only recorded here.
MATCH (a:Activity {id: $activityId})-[:FOR]->(t:Trip)
MERGE (s:Swipe {id: $userId + '|' + $activityId})
ON CREATE SET s.firstAt = $now
SET s.tripId = t.id, s.userId = $userId, s.activityId = $activityId, s.dir = $dir, s.at = $now,
    s.position = $position, s.source = $source, s.ranker = $ranker, s.score = $score
RETURN s.id AS id
