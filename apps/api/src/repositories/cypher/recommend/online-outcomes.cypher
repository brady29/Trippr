// What happened to each shown suggestion: the member's vote on it since, and whether it is planned at that stop.
MATCH (s:SuggestionShown)
WHERE s.at >= $since
OPTIONAL MATCH (:User {id: s.userId})-[v:VOTED]->(:Activity {id: s.activityId})
OPTIONAL MATCH (:Stop {id: s.stopId})-[p:PLANS]->(:Activity {id: s.activityId})
RETURN s.because AS because, s.basis AS basis, s.ranker AS ranker, s.position AS position, s.at AS shownAt,
       v.value AS vote, v.at AS votedAt, count(p) > 0 AS planned
