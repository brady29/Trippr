// Every swipe since $since with who, where and when, for the BigQuery export (which pseudonymises the ids).
MATCH (s:Swipe)
WHERE s.at >= $since
RETURN s.tripId AS tripId, s.userId AS userId, s.activityId AS activityId, s.dir AS dir, s.at AS at,
       s.position AS position, s.source AS source, s.ranker AS ranker, s.score AS score
ORDER BY at
