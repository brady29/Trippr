MERGE (f:FxRates {id: 'boc'})
SET f.date = $date, f.cadPer = $cadPer, f.fetchedAt = $fetchedAt
RETURN f.date AS date
