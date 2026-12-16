// "Ask me first": every change the agent would make comes back as a card to approve.
MATCH (u:User {id: $userId})
SET u.assistantAskFirst = $askFirst
RETURN u.assistantAskFirst AS askFirst
