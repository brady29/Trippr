// Cities on a route that have no cover photo yet and weren't looked up recently (world cities the bundle doesn't cover).
MATCH (c:City)
WHERE c.code IN $codes AND c.cover IS NULL AND (c.coverCheckedAt IS NULL OR c.coverCheckedAt < $staleBefore)
RETURN c.code AS code, c.name AS name, c.lat AS lat, c.lon AS lon
