// Whether a run is still the trip's current one: a run that another took over writes nothing more.
MATCH (t:Trip {id: $tripId})
WHERE t.setupRun = $runId
RETURN t.id AS id
