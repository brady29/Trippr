// Coordinates for cities that had none, found by name and country in the GeoNames world list. A city that has
// coordinates is never changed.
UNWIND $rows AS row
MATCH (c:City {code: row.code})
WHERE c.lat IS NULL OR c.lon IS NULL
SET c.lat = row.lat, c.lon = row.lon, c.geoSource = 'geonames'
RETURN count(c) AS fixed
