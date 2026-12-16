// The linked groups trip chat is copied to.
MATCH (c:TelegramChat)-[:FEEDS]->(:Trip {id: $tripId})
WHERE c.mirror = true
RETURN c.chatId AS chatId
