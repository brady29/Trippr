// A new chat message in a trip; written by a member when $authorId names one.
MATCH (t:Trip {id: $tripId})
CREATE (m:Message)-[:IN]->(t)
SET m += $props
WITH m
OPTIONAL MATCH (u:User {id: $authorId})
FOREACH (_ IN CASE WHEN u IS NULL THEN [] ELSE [1] END | CREATE (u)-[:WROTE]->(m))
RETURN properties(m) AS m
