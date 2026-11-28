// The trip's ledger currency and the travellers who haven't joined yet (JSON).
MATCH (t:Trip {id: $tripId})
RETURN t.ledgerCurrency AS currency, t.ledgerGuests AS guests
