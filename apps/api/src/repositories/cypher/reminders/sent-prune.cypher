// Forget keys whose dates are long past.
MATCH (r:ReminderSent {tripId: $tripId})
WHERE r.sentAt < $before
DELETE r
