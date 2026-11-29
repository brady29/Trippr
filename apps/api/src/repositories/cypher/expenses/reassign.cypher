// Rewrite who paid and the shares after a guest is merged into a member's account.
MATCH (e:Expense {id: $id})
SET e.paidBy = $paidBy, e.shares = $shares, e.split = $split, e.version = e.version + 1, e.updatedAt = $now
RETURN e.id AS id
