// The trip's must dos (a yes that counts double in the fit) and skips (pushed to the back of that member's deck).
MATCH (s:Swipe {tripId: $tripId})
WHERE s.dir IN ['must', 'skip']
RETURN s.userId AS userId, s.activityId AS activityId, s.dir AS dir
