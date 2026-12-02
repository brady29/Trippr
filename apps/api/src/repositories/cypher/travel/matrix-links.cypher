// Stored travel links between any two of a set of cities (each direction and mode is its own LINK).
MATCH (a:City)-[l:LINK]->(b:City)
WHERE a.code IN $codes AND b.code IN $codes
RETURN a.code AS from, b.code AS to, l.mode AS mode, l.minutes AS minutes, l.costCad AS costCad, l.source AS source, l.note AS note
