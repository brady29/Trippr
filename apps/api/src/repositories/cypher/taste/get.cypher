// One person's taste quiz (JSON), null when they haven't answered or skipped it.
MATCH (u:User {id: $userId})
RETURN u.tasteJson AS json
