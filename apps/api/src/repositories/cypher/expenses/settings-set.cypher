MATCH (t:Trip {id: $tripId})
SET t.ledgerCurrency = $currency, t.ledgerGuests = $guests
RETURN t.id AS id
