// One agent thread moves to the account under the account's id for that trip.
MATCH (g:User {id: $guestId})-[a:ASKED]->(t:AssistantThread {id: $oldId})
MATCH (u:User {id: $userId})
SET t.id = $newId
CREATE (u)-[:ASKED]->(t)
DELETE a
RETURN t.id AS id
