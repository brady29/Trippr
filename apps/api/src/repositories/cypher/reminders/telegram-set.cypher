MATCH (t:Trip {id: $tripId})
SET t.remindersTelegram = $on
RETURN t.remindersTelegram AS on
