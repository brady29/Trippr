// The airports that serve each of a set of cities (their hub ids, which are the airport codes).
MATCH (c:City)
WHERE c.code IN $codes
MATCH (h:Hub {kind: 'airport'})-[:SERVES]->(c)
RETURN c.code AS code, collect(DISTINCT h.hubId) AS airports
