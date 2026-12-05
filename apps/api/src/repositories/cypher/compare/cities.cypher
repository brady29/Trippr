// Query 3: compare two routes by the cities they visit. Each list keeps its route's own order (a city visited
// twice counts from its first visit), so "only in A" reads the way the route runs.
MATCH (:Route {id: $a})-[:HAS_STOP]->(sa:Stop)-[:AT]->(ca:City)
WITH ca, min(sa.order) AS firstA
ORDER BY firstA
WITH collect(ca) AS citiesA
MATCH (:Route {id: $b})-[:HAS_STOP]->(sb:Stop)-[:AT]->(cb:City)
WITH citiesA, cb, min(sb.order) AS firstB
ORDER BY firstB
WITH citiesA, collect(cb) AS citiesB
RETURN [c IN citiesA WHERE c IN citiesB | c.name] AS shared,
       [c IN citiesA WHERE NOT c IN citiesB | c.name] AS onlyA,
       [c IN citiesB WHERE NOT c IN citiesA | c.name] AS onlyB
