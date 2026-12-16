MATCH (t:Trip {id: $tripId})
RETURN coalesce(t.sample, false) AS sample
