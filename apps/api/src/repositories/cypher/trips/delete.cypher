// Deleting a trip, last step: what points at it (inbox items, invites, linked chats, members' calendar feeds,
// assistant threads, suggestion and reminder records), then the trip itself with its memberships.
MATCH (t:Trip {id: $tripId})
OPTIONAL MATCH (t)-[:HAS_INBOX_ITEM]->(i:InboxItem)
WITH t, collect(i) AS gone
OPTIONAL MATCH (inv:Invite)-[:TO]->(t)
WITH t, gone + collect(inv) AS gone
OPTIONAL MATCH (c:TelegramChat)-[:FEEDS]->(t)
WITH t, gone + collect(c) AS gone
OPTIONAL MATCH (f:CalendarFeed {tripId: $tripId})
WITH t, gone + collect(f) AS gone
OPTIONAL MATCH (th:AssistantThread {tripId: $tripId})
WITH t, gone + collect(th) AS gone
OPTIONAL MATCH (ss:SuggestionShown {tripId: $tripId})
WITH t, gone + collect(ss) AS gone
OPTIONAL MATCH (rs:ReminderSent {tripId: $tripId})
WITH t, gone + collect(rs) AS gone
FOREACH (n IN gone | DETACH DELETE n)
DETACH DELETE t
RETURN 1 AS ok
