// A city's cover photo (JSON), or null when none was found; coverCheckedAt says when it was looked up.
MATCH (c:City {code: $code})
SET c.cover = $cover, c.coverCheckedAt = $now
RETURN c.code AS code
