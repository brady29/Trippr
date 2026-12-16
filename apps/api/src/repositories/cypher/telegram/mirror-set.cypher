// "Mirror chat" on or off for a group linked to this trip.
MATCH (c:TelegramChat {chatId: $chatId})-[:FEEDS]->(:Trip {id: $tripId})
WHERE c.kind = 'group'
SET c.mirror = $on
RETURN c.chatId AS chatId
