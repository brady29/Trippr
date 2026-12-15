// Deleting a trip, all in one statement so it is atomic: a write that lands while the trip is being deleted either
// finishes first (and goes with it) or finds no trip, and nothing is ever left half deleted.
//  1. its routes, with their stops, the tickets into them and the tickets home;
//  2. its library (ideas and their comments, areas and the catalogue hotels in them, its own hotels, expenses,
//     to-dos). Anything another trip also holds (a catalogue place loaded into both) stays for that trip;
//  3. what points at it (inbox items, invites, linked chats, members' calendar feeds, assistant threads, suggestion
//     and reminder records), then the trip itself with its memberships.
MATCH (t:Trip {id: $tripId})
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(r:Route)
OPTIONAL MATCH (r)-[:HAS_STOP]->(s:Stop)
OPTIONAL MATCH (s)-[:ARRIVES_VIA]->(l:Leg)
WITH t, collect(DISTINCT r) AS routes, collect(DISTINCT s) AS stops, collect(DISTINCT l) AS legs
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(:Route)-[:RETURNS_VIA]->(h:Leg)
WITH t, routes, stops, legs + collect(DISTINCT h) AS legs
OPTIONAL MATCH (t)<-[:FOR]-(x)
OPTIONAL MATCH (x)-[:FOR]->(other:Trip)
WHERE other.id <> $tripId
WITH t, routes, stops, legs, x, count(other) AS others
WITH t, routes, stops, legs, CASE WHEN others = 0 THEN x ELSE null END AS x
OPTIONAL MATCH (cm:Comment)-[:ON]->(x)
OPTIONAL MATCH (ch:Hotel)-[:IN]->(x)
WHERE ch.catalogue = true
WITH t, routes, stops, legs, collect(DISTINCT x) AS own, collect(DISTINCT cm) AS comments, collect(DISTINCT ch) AS hotels
OPTIONAL MATCH (t)-[:HAS_INBOX_ITEM]->(i:InboxItem)
WITH t, routes, stops, legs, own, comments, hotels, collect(i) AS gone
OPTIONAL MATCH (inv:Invite)-[:TO]->(t)
WITH t, routes, stops, legs, own, comments, hotels, gone + collect(inv) AS gone
OPTIONAL MATCH (c:TelegramChat)-[:FEEDS]->(t)
WITH t, routes, stops, legs, own, comments, hotels, gone + collect(c) AS gone
OPTIONAL MATCH (f:CalendarFeed {tripId: $tripId})
WITH t, routes, stops, legs, own, comments, hotels, gone + collect(f) AS gone
OPTIONAL MATCH (th:AssistantThread {tripId: $tripId})
WITH t, routes, stops, legs, own, comments, hotels, gone + collect(th) AS gone
OPTIONAL MATCH (ss:SuggestionShown {tripId: $tripId})
WITH t, routes, stops, legs, own, comments, hotels, gone + collect(ss) AS gone
OPTIONAL MATCH (rs:ReminderSent {tripId: $tripId})
WITH t, routes, stops, legs, own, comments, hotels, gone + collect(rs) AS gone
FOREACH (n IN legs | DETACH DELETE n)
FOREACH (n IN stops | DETACH DELETE n)
FOREACH (n IN routes | DETACH DELETE n)
FOREACH (n IN comments | DETACH DELETE n)
FOREACH (n IN hotels | DETACH DELETE n)
FOREACH (n IN own | DETACH DELETE n)
FOREACH (n IN gone | DETACH DELETE n)
DETACH DELETE t
RETURN 1 AS ok
