// Trips a guest owns.
MATCH (:User {id: $userId})-[:MEMBER_OF {role: 'owner'}]->(t:Trip)
RETURN count(t) AS n
