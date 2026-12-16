// Forgets AI usage counters from before $before (YYYY-MM-DD).
MATCH (u:Usage)
WHERE u.day < $before
DELETE u
