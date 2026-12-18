// A new trip starts with its creator as owner and one empty current route.
// Trip setup's answers (the quiz) are kept as JSON for the planner; null when the trip was made without them.
MATCH (u:User {id: $userId})
CREATE (t:Trip {id: $id, name: $name, startDate: $startDate, createdAt: $now})
SET t.shape = $shape, t.homeCity = $homeCity, t.travellers = $travellers, t.latestReturn = $latestReturn,
    t.homeCityCode = $homeCityCode, t.homeLat = $homeLat, t.homeLon = $homeLon,
    t.styleStay = $styleStay, t.styleFood = $styleFood, t.styleActivities = $styleActivities, t.styleFlight = $styleFlight,
    t.budgetPerPerson = $budgetPerPerson, t.budgetMode = $budgetMode,
    t.setupAnswers = $setupAnswers, t.setupState = CASE WHEN $setupAnswers IS NULL THEN null ELSE 'ready' END
CREATE (u)-[:MEMBER_OF {role: 'owner', at: $now}]->(t)
CREATE (t)-[:HAS_ROUTE]->(:Route {id: $routeId, name: 'Main', tags: [], isCurrent: true, version: 0, createdAt: $now})
RETURN t.id AS id
