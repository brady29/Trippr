// Where a trip's reminders go: its Telegram switch, and each member's email and choice.
MATCH (t:Trip {id: $tripId})
OPTIONAL MATCH (u:User)-[m:MEMBER_OF]->(t)
RETURN t.name AS name, t.remindersTelegram AS telegram,
       collect({id: u.id, name: u.name, email: u.email, digestEmail: m.digestEmail}) AS members
