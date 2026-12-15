// Nothing got through: let the notice be tried again.
MATCH (n:NoticeSent {id: $id})
DELETE n
