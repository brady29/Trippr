MATCH (r:ReminderSent {tripId: $tripId})
RETURN r.key AS key, r.sentAt AS sentAt
