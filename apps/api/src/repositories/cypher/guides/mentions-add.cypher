// Only ideas in the guide's own trip can be mentioned.
MATCH (g:Guide {id: $id})-[:FOR]->(trip:Trip)
UNWIND $ids AS aid
MATCH (a:Activity {id: aid})-[:FOR]->(trip)
MERGE (g)-[:MENTIONS]->(a)
RETURN count(a) AS n
