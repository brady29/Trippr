MATCH (f:Upload {id: $id})
RETURN f.id AS id, f.tripId AS tripId, f.path AS path, f.contentType AS contentType, f.bytes AS bytes, f.createdBy AS createdBy, f.createdAt AS createdAt
