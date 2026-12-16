// Plan the copied ideas at the new stops, on the same day of the stop. Catalogue places join the new trip's library.
MATCH (t:Trip {id: $tripId})
UNWIND $plans AS p
MATCH (s:Stop {id: p.stopId}), (a:Activity {id: p.activityId})
MERGE (a)-[:FOR]->(t)
MERGE (s)-[pl:PLANS]->(a)
SET pl.day = p.day, pl.startTime = p.startTime, pl.durationMin = p.durationMin
RETURN count(pl) AS plans
