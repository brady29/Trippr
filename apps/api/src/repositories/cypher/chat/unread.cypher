// Messages from others since the member last read the chat, and when that was.
MATCH (u:User {id: $userId})-[:MEMBER_OF]->(t:Trip {id: $tripId})
OPTIONAL MATCH (u)-[r:READ_UP_TO]->(t)
WITH t, r.at AS since
OPTIONAL MATCH (m:Message)-[:IN]->(t)
WHERE m.deletedAt IS NULL AND (m.authorId IS NULL OR m.authorId <> $userId) AND (since IS NULL OR m.createdAt > since)
RETURN since AS readUpTo, count(m) AS unread
