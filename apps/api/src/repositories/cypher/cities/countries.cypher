MATCH (k:Country)
WHERE k.iso IN $isos
RETURN k.iso AS iso, k.name AS name
