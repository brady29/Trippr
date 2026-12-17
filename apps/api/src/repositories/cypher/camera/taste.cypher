// The member's stored taste profile (spec feature 6), for the camera's diet and allergy flags. Null when there is none.
MATCH (u:User {id: $userId})
RETURN u.tasteJson AS json
