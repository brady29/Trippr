// The Instagram accounts feeding a trip.
MATCH (a:InstagramUser)-[:FEEDS]->(:Trip {id: $tripId})
OPTIONAL MATCH (a)-[:LINKED_BY]->(u:User)
RETURN a.igsid AS igsid, a.username AS username, a.name AS name, a.linkedAt AS linkedAt, u.name AS linkedBy
ORDER BY a.linkedAt
