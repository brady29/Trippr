// Suggestions the guest was shown, so the online metrics follow the person.
MATCH (s:SuggestionShown {userId: $guestId})
SET s.userId = $userId
RETURN count(s) AS n
