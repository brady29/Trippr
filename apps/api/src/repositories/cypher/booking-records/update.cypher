// Change a booking record's state: its checkout session, or how it settled.
MATCH (b:Booking {id: $id})
SET b += $props
RETURN b.id AS id
