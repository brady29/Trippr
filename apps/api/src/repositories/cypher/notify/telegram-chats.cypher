// The member's own direct chats with the bot (a group chat is the trip's, not theirs).
MATCH (c:TelegramChat {kind: 'private'})-[:LINKED_BY]->(:User {id: $userId})
RETURN DISTINCT c.chatId AS chatId
