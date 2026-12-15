// How many ideas trips have in each city: a rough measure of how much Gadaboo knows there (only the counts leave).
UNWIND $codes AS code
MATCH (c:City {code: code})
OPTIONAL MATCH (a:Activity)-[:IN]->(c)
RETURN c.code AS code, count(a) AS ideas
