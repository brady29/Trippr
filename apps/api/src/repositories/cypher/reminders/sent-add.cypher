// Record reminders as sent (idempotent).
UNWIND $keys AS key
MERGE (r:ReminderSent {id: $tripId + '|' + key})
ON CREATE SET r.tripId = $tripId, r.key = key, r.sentAt = $now
RETURN count(r) AS n
