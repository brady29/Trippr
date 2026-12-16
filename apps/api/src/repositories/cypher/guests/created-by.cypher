// Who made each idea, area, hotel, invite, file, to-do and expense: the guest's become the account's.
MATCH (n)
WHERE (n:Activity OR n:Area OR n:Hotel OR n:Invite OR n:Upload OR n:Todo OR n:Expense) AND n.createdBy = $guestId
SET n.createdBy = $userId
RETURN count(n) AS n
