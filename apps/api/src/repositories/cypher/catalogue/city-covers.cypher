// City cover photos from the bundle (city_covers.json). Only cities already in the graph; a cover the bundle
// doesn't list is kept, so a city looked up live keeps its photo.
UNWIND $rows AS row
MATCH (c:City {code: row.code})
SET c.cover = row.cover, c.coverCheckedAt = $now, c.coverSource = row.source
RETURN count(c) AS n
