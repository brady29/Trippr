MATCH (t:Trip)-[:HAS_ROUTE]->(r:Route {id: $routeId})
OPTIONAL MATCH (r)-[:DERIVED_FROM]->(p:Route)
RETURN r {.id, .name, .tags, .isCurrent, .version, .createdAt} AS route,
       t {.id, .name, .startDate, .shape, .homeCity, .travellers, .latestReturn, .budgetPerPerson, .styleStay, .styleFood, .styleActivities, .styleFlight, .homeCityCode, .homeLat, .homeLon, .budgetMode, .archivedAt} AS trip,
       p {.id, .name} AS derivedFrom
