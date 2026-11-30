// Suggestions a member was shown at a stop: one node per member, stop and place (the first time it was shown counts).
UNWIND $rows AS row
MERGE (s:SuggestionShown {id: $userId + '|' + $stopId + '|' + row.activityId})
ON CREATE SET s.tripId = $tripId, s.stopId = $stopId, s.userId = $userId, s.activityId = row.activityId,
              s.position = row.position, s.because = row.because, s.basis = $basis, s.ranker = $ranker, s.at = $now, s.times = 1
ON MATCH SET s.times = coalesce(s.times, 1) + 1, s.lastAt = $now
RETURN count(s) AS n
