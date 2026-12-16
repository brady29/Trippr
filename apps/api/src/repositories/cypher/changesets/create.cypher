// Records one change set: (:User)-[:MADE]->(:ChangeSet)-[:ON]->(:Route). Changes to a city's ideas only have no route.
MATCH (u:User {id: $actorId})
CREATE (u)-[:MADE]->(c:ChangeSet)
SET c += $props
WITH c
OPTIONAL MATCH (r:Route {id: $routeId})
FOREACH (_ IN CASE WHEN r IS NULL THEN [] ELSE [1] END | CREATE (c)-[:ON]->(r))
RETURN c.id AS id
