// Counts one more email today to the trip's address from a sender Gadaboo couldn't tie to the trip, for the daily
// limit; returns today's count.
MATCH (t:Trip {id: $tripId})
WITH t, CASE WHEN t.inboundDay = $day THEN coalesce(t.inboundCount, 0) + 1 ELSE 1 END AS n
SET t.inboundDay = $day, t.inboundCount = n
RETURN n AS count
