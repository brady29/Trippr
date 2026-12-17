// Remembered geocoder answers that found a point for some search texts (any geocoder): a lookup that found a point
// and still marked the activity not_found turned it down for being too far from the city.
UNWIND $suffixes AS suffix
MATCH (g:GeocodeCache)
WHERE g.found = true AND g.key ENDS WITH suffix
RETURN suffix, g.lat AS lat, g.lon AS lon
