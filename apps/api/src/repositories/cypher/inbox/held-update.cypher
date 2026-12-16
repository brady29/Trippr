MATCH (m:HeldMessage {id: $id})
SET m.status = $status, m.tripId = $tripId, m.note = $note
RETURN m.id AS id
