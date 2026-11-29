// The stored exchange rates (one node), and when they were fetched.
MATCH (f:FxRates {id: 'boc'})
RETURN f.date AS date, f.cadPer AS cadPer, f.fetchedAt AS fetchedAt
