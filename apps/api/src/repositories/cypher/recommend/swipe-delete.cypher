// Undo: forget a member's swipe on an activity.
MATCH (s:Swipe {id: $userId + '|' + $activityId})
DELETE s
