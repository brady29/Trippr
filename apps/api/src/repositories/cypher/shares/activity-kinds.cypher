// Which planned activities are catalogue places (shared between trips) and which the group wrote itself.
UNWIND $ids AS id
MATCH (a:Activity {id: id})
RETURN a.id AS id, coalesce(a.catalogue, false) AS catalogue
