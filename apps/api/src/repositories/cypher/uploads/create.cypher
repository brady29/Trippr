// A file Gadaboo keeps for a trip (bytes in the uploads bucket or the local folder).
CREATE (f:Upload {id: $id, tripId: $tripId, path: $path, contentType: $contentType, bytes: $bytes, createdBy: $createdBy, createdAt: $createdAt})
RETURN f.id AS id
