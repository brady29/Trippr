// Deleting a trip, all in one statement, so nothing is ever left half deleted.
// Before it reads what hangs off them it locks the trip, its routes and stops and all it holds (by writing to them): a write
// that would add to them (an idea, a stop, a ticket, a comment) then waits for the delete and fails, rather than
// landing in between and being left behind. FalkorDB runs writes one at a time anyway; Neo4j reads committed data,
// so there the locks are what keep it whole. Places other trips also hold are never locked: only those held by this
// trip alone are, and then counted again, so one loaded into another trip in between is seen, kept and unmarked.
// (On Neo4j a shared place can end up held by no trip, if its other trip lets go of it at the same moment. That is
// harmless: catalogue places are MERGEd by id, so the next trip to load that city links it again.)
//  1. its routes, with their stops, the tickets into them and the tickets home;
//  2. its library (ideas and their comments, areas and the catalogue hotels in them, its own hotels, expenses,
//     to-dos). Anything another trip also holds (a catalogue place loaded into both) stays for that trip;
//  3. what points at it (inbox items and messages, invites, linked chats and Instagram accounts, members' calendar feeds,
//     assistant threads, suggestion and reminder records, trip chat messages and the records of its kept files), then
//     the trip itself with its memberships. The files' bytes are removed after this, by the file store (DELETE /trips/:id).
// Each WITH keeps the lists so far and collects one new one under its own name (Neo4j won't mix a collect with the
// variables it groups by), and the lists are only joined once nothing more is collected.
MATCH (t:Trip {id: $tripId})
SET t.deletingAt = $now
WITH t
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(r:Route)
WITH t, collect(DISTINCT r) AS routes
FOREACH (n IN routes | SET n.deletingAt = $now)
WITH t, routes
OPTIONAL MATCH (t)<-[:FOR]-(x)
OPTIONAL MATCH (x)-[:FOR]->(other:Trip)
WHERE other.id <> $tripId
WITH t, routes, x, count(other) AS others
WITH t, routes, collect(DISTINCT CASE WHEN others = 0 THEN x ELSE null END) AS alone
FOREACH (n IN alone | SET n.deletingAt = $now)
WITH t, routes, alone
UNWIND CASE WHEN size(alone) = 0 THEN [null] ELSE alone END AS y
OPTIONAL MATCH (y)-[:FOR]->(other:Trip)
WHERE other.id <> $tripId
WITH t, routes, y, count(other) AS others
WITH t, routes, collect(CASE WHEN others = 0 THEN y ELSE null END) AS own, collect(CASE WHEN others > 0 THEN y ELSE null END) AS kept
FOREACH (n IN kept | SET n.deletingAt = null)
WITH t, routes, own
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(:Route)-[:HAS_STOP]->(s:Stop)
WITH t, routes, own, collect(DISTINCT s) AS stops
FOREACH (n IN stops | SET n.deletingAt = $now)
WITH t, routes, own, stops
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(:Route)-[:HAS_STOP]->(:Stop)-[:ARRIVES_VIA]->(l:Leg)
WITH t, routes, own, stops, collect(DISTINCT l) AS legsIn
OPTIONAL MATCH (t)-[:HAS_ROUTE]->(:Route)-[:RETURNS_VIA]->(h:Leg)
WITH t, routes, own, stops, legsIn, collect(DISTINCT h) AS legsHome
OPTIONAL MATCH (t)<-[:FOR]-(y)<-[:ON]-(cm:Comment)
WHERE y IN own
WITH t, routes, own, stops, legsIn, legsHome, collect(DISTINCT cm) AS comments
OPTIONAL MATCH (t)<-[:FOR]-(z)<-[:IN]-(ch:Hotel)
WHERE z IN own AND ch.catalogue = true
WITH t, routes, own, stops, legsIn, legsHome, comments, collect(DISTINCT ch) AS hotels
OPTIONAL MATCH (t)-[:HAS_INBOX_ITEM|HAS_INBOX_MESSAGE]->(i)
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, collect(DISTINCT i) AS inbox
OPTIONAL MATCH (inv:Invite)-[:TO]->(t)
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, collect(DISTINCT inv) AS invites
OPTIONAL MATCH (c:TelegramChat)-[:FEEDS]->(t)
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, collect(DISTINCT c) AS chats
OPTIONAL MATCH (ig:InstagramUser)-[:FEEDS]->(t)
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, chats, collect(DISTINCT ig) AS igs
OPTIONAL MATCH (f:CalendarFeed {tripId: $tripId})
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, chats, igs, collect(DISTINCT f) AS feeds
OPTIONAL MATCH (th:AssistantThread {tripId: $tripId})
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, chats, igs, feeds, collect(DISTINCT th) AS threads
OPTIONAL MATCH (ss:SuggestionShown {tripId: $tripId})
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, chats, igs, feeds, threads, collect(DISTINCT ss) AS shown
OPTIONAL MATCH (rs:ReminderSent {tripId: $tripId})
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, chats, igs, feeds, threads, shown, collect(DISTINCT rs) AS sent
OPTIONAL MATCH (msg:Message {tripId: $tripId})
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, chats, igs, feeds, threads, shown, sent, collect(DISTINCT msg) AS messages
OPTIONAL MATCH (up:Upload {tripId: $tripId})
WITH t, routes, own, stops, legsIn, legsHome, comments, hotels, inbox, invites, chats, igs, feeds, threads, shown, sent, messages, collect(DISTINCT up) AS uploads
WITH t, routes, own, stops, legsIn + legsHome AS legs, comments, hotels, inbox + invites + chats + igs + feeds + threads + shown + sent + messages + uploads AS gone
FOREACH (n IN legs | DETACH DELETE n)
FOREACH (n IN stops | DETACH DELETE n)
FOREACH (n IN routes | DETACH DELETE n)
FOREACH (n IN comments | DETACH DELETE n)
FOREACH (n IN hotels | DETACH DELETE n)
FOREACH (n IN own | DETACH DELETE n)
FOREACH (n IN gone | DETACH DELETE n)
DETACH DELETE t
RETURN 1 AS ok
