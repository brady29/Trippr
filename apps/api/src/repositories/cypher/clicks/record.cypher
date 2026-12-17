// One counted click on a booking link: a counter per UTC day, site, kind and trip (the trip only if it exists).
OPTIONAL MATCH (t:Trip {id: $tripId})
WITH t.id AS tripId
MERGE (c:BookingClick {id: $day + '|' + $site + '|' + $kind + '|' + coalesce(tripId, '')})
ON CREATE SET c.day = $day, c.site = $site, c.kind = $kind, c.tripId = tripId, c.count = 0
SET c.count = c.count + 1
RETURN c.count AS count, c.tripId AS tripId
