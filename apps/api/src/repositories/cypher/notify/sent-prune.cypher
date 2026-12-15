// Forget notices from long-past days.
MATCH (n:NoticeSent)
WHERE n.day < $before
DELETE n
