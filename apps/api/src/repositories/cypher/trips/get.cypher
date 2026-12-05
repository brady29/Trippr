MATCH (t:Trip {id: $tripId})
RETURN t {.id, .name, .startDate, .homeCity, .travellers, .latestReturn, .budgetPerPerson, .styleStay, .styleFood, .styleActivities, .styleFlight, .homeCityCode, .homeLat, .homeLon, .budgetMode, .archivedAt} AS trip
