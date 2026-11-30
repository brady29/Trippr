MATCH (c:City)
WHERE c.code IN $codes
RETURN c.code AS code
