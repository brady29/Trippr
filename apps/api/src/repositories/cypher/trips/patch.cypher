// With $guard, the write only happens while the dates and shape are still the ones the caller checked.
MATCH (t:Trip {id: $tripId})
WHERE NOT $guard
   OR (t.startDate = $guardStart AND coalesce(t.latestReturn, '') = coalesce($guardLatest, '') AND coalesce(t.shape, '') = coalesce($guardShape, ''))
SET t.name = coalesce($name, t.name),
    t.startDate = coalesce($startDate, t.startDate),
    t.shape = coalesce($shape, t.shape),
    t.homeCity = coalesce($homeCity, t.homeCity),
    t.travellers = coalesce($travellers, t.travellers),
    t.latestReturn = CASE WHEN $setLatestReturn THEN $latestReturn ELSE t.latestReturn END,
    t.budgetPerPerson = CASE WHEN $setBudget THEN $budgetPerPerson ELSE t.budgetPerPerson END,
    t.budgetMode = CASE WHEN $setBudget THEN (CASE WHEN $budgetPerPerson IS NULL THEN null ELSE 'set' END) ELSE t.budgetMode END,
    t.styleStay = coalesce($styleStay, t.styleStay),
    t.styleFood = coalesce($styleFood, t.styleFood),
    t.styleActivities = coalesce($styleActivities, t.styleActivities),
    t.styleFlight = coalesce($styleFlight, t.styleFlight),
    t.homeCityCode = CASE WHEN $setHome THEN $homeCityCode ELSE t.homeCityCode END,
    t.homeLat = CASE WHEN $setHome THEN $homeLat ELSE t.homeLat END,
    t.homeLon = CASE WHEN $setHome THEN $homeLon ELSE t.homeLon END,
    t.archivedAt = CASE WHEN $setArchived THEN $archivedAt ELSE t.archivedAt END
RETURN t.id AS id
