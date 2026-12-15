// Deleting a trip, step 2: its library (ideas and their comments, areas and the hotels in them, hotels,
// expenses, to-dos). Anything another trip also holds (a catalogue place loaded into both) stays for that trip.
MATCH (t:Trip {id: $tripId})<-[:FOR]-(x)
OPTIONAL MATCH (x)-[:FOR]->(other:Trip)
WHERE other.id <> $tripId
WITH x, count(other) AS others
WHERE others = 0
OPTIONAL MATCH (cm:Comment)-[:ON]->(x)
OPTIONAL MATCH (h:Hotel)-[:IN]->(x)
WITH collect(DISTINCT x) AS own, collect(DISTINCT cm) AS comments, collect(DISTINCT h) AS hotels
FOREACH (n IN comments | DETACH DELETE n)
FOREACH (n IN hotels | DETACH DELETE n)
FOREACH (n IN own | DETACH DELETE n)
